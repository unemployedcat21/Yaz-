package az.yazi.app.bubble;

import android.accessibilityservice.AccessibilityService;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Grammarly-style bubble inside other apps.
 *
 * Privacy contract (also stated in the app UI): this service only reads
 * the currently focused editable text field, checks it on-device with
 * OnDeviceChecker, and shows suggestions in an overlay bubble. Text is
 * never stored, never sent anywhere, and other apps' content (messages
 * you received, passwords) is not read: password fields are skipped and
 * only editable nodes are inspected.
 */
public class YaziAccessibilityService extends AccessibilityService
    implements BubbleOverlay.Listener {

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private OnDeviceChecker checker;
    private BubbleOverlay overlay;
    private List<OnDeviceChecker.Issue> currentIssues = new ArrayList<>();
    private String currentText = "";
    private Runnable pendingCheck;
    private boolean panelWanted = false;

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        checker = new OnDeviceChecker();
        overlay = new BubbleOverlay(this, this);
        executor.execute(() -> checker.load(this));
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null || overlay == null) return;
        CharSequence pkg = event.getPackageName();
        if (pkg != null && pkg.toString().equals(getPackageName())) {
            overlay.hideBubble(); // Yazı's own editor already has underlines
            return;
        }
        int type = event.getEventType();
        if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            // New app/window: re-evaluate on the next focus/text event.
            return;
        }
        if (type != AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED
            && type != AccessibilityEvent.TYPE_VIEW_FOCUSED
            && type != AccessibilityEvent.TYPE_VIEW_TEXT_SELECTION_CHANGED) {
            return;
        }
        AccessibilityNodeInfo source = event.getSource();
        if (source == null) return;
        try {
            if (!source.isEditable() || source.isPassword()) {
                overlay.hideBubble();
                return;
            }
            CharSequence text = source.getText();
            scheduleCheck(text == null ? "" : text.toString());
        } finally {
            source.recycle();
        }
    }

    private void scheduleCheck(String text) {
        currentText = text;
        if (pendingCheck != null) handler.removeCallbacks(pendingCheck);
        pendingCheck = () -> {
            final String snapshot = currentText;
            executor.execute(() -> {
                if (!checker.isLoaded()) checker.load(this);
                List<OnDeviceChecker.Issue> issues = checker.check(snapshot);
                handler.post(() -> {
                    if (!snapshot.equals(currentText)) return; // stale
                    currentIssues = issues;
                    if (snapshot.trim().isEmpty()) {
                        overlay.hideBubble();
                        return;
                    }
                    overlay.showBubble(issues.size());
                    if (panelWanted && overlay.isPanelShown()) {
                        overlay.showPanel(issues);
                    }
                });
            });
        };
        handler.postDelayed(pendingCheck, 700);
    }

    @Override
    public void onBubbleTap() {
        if (overlay.isPanelShown()) {
            panelWanted = false;
            overlay.hidePanel();
        } else {
            panelWanted = true;
            overlay.showPanel(currentIssues);
        }
    }

    @Override
    public void onFix(OnDeviceChecker.Issue issue) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return;
        try {
            AccessibilityNodeInfo editable = findFocusedEditable(root);
            if (editable == null) return;
            CharSequence current = editable.getText();
            String text = current == null ? "" : current.toString();
            if (issue.start < 0 || issue.end > text.length()
                || issue.replacement == null) {
                editable.recycle();
                return;
            }
            String fixed = text.substring(0, issue.start)
                + issue.replacement + text.substring(issue.end);
            Bundle args = new Bundle();
            args.putCharSequence(
                AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, fixed);
            boolean ok = editable.performAction(
                AccessibilityNodeInfo.ACTION_SET_TEXT, args);
            if (ok) {
                int caret = issue.start + issue.replacement.length();
                Bundle sel = new Bundle();
                sel.putInt(
                    AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, caret);
                sel.putInt(
                    AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, caret);
                editable.performAction(
                    AccessibilityNodeInfo.ACTION_SET_SELECTION, sel);
                currentText = fixed;
                scheduleCheck(fixed);
            }
            editable.recycle();
        } finally {
            root.recycle();
        }
    }

    private AccessibilityNodeInfo findFocusedEditable(AccessibilityNodeInfo node) {
        if (node == null) return null;
        if (node.isEditable() && node.isFocused() && !node.isPassword()) {
            return AccessibilityNodeInfo.obtain(node);
        }
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) continue;
            AccessibilityNodeInfo found = findFocusedEditable(child);
            child.recycle();
            if (found != null) return found;
        }
        return null;
    }

    @Override
    public void onInterrupt() {
        if (overlay != null) overlay.hideBubble();
    }

    @Override
    public void onDestroy() {
        if (pendingCheck != null) handler.removeCallbacks(pendingCheck);
        if (overlay != null) overlay.destroy();
        executor.shutdownNow();
        super.onDestroy();
    }
}
