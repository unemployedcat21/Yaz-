package az.yazi.app.bubble;

import android.content.Context;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.List;

/**
 * Grammarly-style floating bubble + suggestion panel, drawn with
 * WindowManager (SYSTEM_ALERT_WINDOW / "display over other apps").
 * All views are built in code so the generated Android project needs no
 * layout resources beyond the accessibility config.
 */
public class BubbleOverlay {

    public interface Listener {
        void onFix(OnDeviceChecker.Issue issue);
        void onBubbleTap();
    }

    private final Context context;
    private final WindowManager windowManager;
    private final Listener listener;

    private FrameLayout bubbleView;
    private TextView badgeView;
    private LinearLayout panelView;
    private WindowManager.LayoutParams bubbleParams;
    private boolean bubbleShown = false;
    private boolean panelShown = false;

    public BubbleOverlay(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
        this.windowManager =
            (WindowManager) context.getSystemService(Context.WINDOW_SERVICE);
    }

    public boolean canDraw() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M
            || Settings.canDrawOverlays(context);
    }

    private int dp(int value) {
        return (int) TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP, value,
            context.getResources().getDisplayMetrics());
    }

    private int overlayType() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            : WindowManager.LayoutParams.TYPE_PHONE;
    }

    private GradientDrawable circle(int color) {
        GradientDrawable d = new GradientDrawable();
        d.setShape(GradientDrawable.OVAL);
        d.setColor(color);
        return d;
    }

    private GradientDrawable rounded(int color, int radiusDp) {
        GradientDrawable d = new GradientDrawable();
        d.setShape(GradientDrawable.RECTANGLE);
        d.setCornerRadius(dp(radiusDp));
        d.setColor(color);
        return d;
    }

    /** Show/update the bubble. Count 0 = green, otherwise red badge. */
    public void showBubble(int issueCount) {
        if (!canDraw()) return;
        if (bubbleView == null) buildBubble();
        badgeView.setText(String.valueOf(issueCount));
        badgeView.setVisibility(issueCount > 0 ? View.VISIBLE : View.GONE);
        bubbleView.setContentDescription(issueCount > 0
            ? "Yazı: " + issueCount + " təklif var"
            : "Yazı: səhv tapılmadı");
        if (!bubbleShown) {
            try {
                windowManager.addView(bubbleView, bubbleParams);
                bubbleShown = true;
            } catch (Exception ignored) {
                // Overlay permission revoked mid-flight; app status screen
                // will guide the user to re-enable it.
            }
        }
    }

    private void buildBubble() {
        bubbleView = new FrameLayout(context);
        TextView letter = new TextView(context);
        letter.setText("Y");
        letter.setTextColor(Color.WHITE);
        letter.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        letter.setGravity(Gravity.CENTER);
        letter.setBackground(circle(Color.parseColor("#6e3cc0")));
        FrameLayout.LayoutParams letterParams =
            new FrameLayout.LayoutParams(dp(52), dp(52));
        letterParams.gravity = Gravity.CENTER;
        bubbleView.addView(letter, letterParams);

        badgeView = new TextView(context);
        badgeView.setTextColor(Color.WHITE);
        badgeView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        badgeView.setGravity(Gravity.CENTER);
        badgeView.setBackground(circle(Color.parseColor("#d93025")));
        FrameLayout.LayoutParams badgeParams =
            new FrameLayout.LayoutParams(dp(22), dp(22));
        badgeParams.gravity = Gravity.TOP | Gravity.END;
        bubbleView.addView(badgeView, badgeParams);

        bubbleParams = new WindowManager.LayoutParams(
            dp(60), dp(60), overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT);
        bubbleParams.gravity = Gravity.TOP | Gravity.END;
        bubbleParams.x = dp(12);
        bubbleParams.y = dp(180);

        // Tap opens the panel; drag moves the bubble vertically.
        bubbleView.setOnTouchListener(new View.OnTouchListener() {
            private float downY;
            private int startY;
            private boolean moved;

            @Override
            public boolean onTouch(View v, MotionEvent event) {
                switch (event.getAction()) {
                    case MotionEvent.ACTION_DOWN:
                        downY = event.getRawY();
                        startY = bubbleParams.y;
                        moved = false;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        int dy = (int) (event.getRawY() - downY);
                        if (Math.abs(dy) > dp(8)) moved = true;
                        if (moved) {
                            bubbleParams.y = Math.max(0, startY + dy);
                            try {
                                windowManager.updateViewLayout(bubbleView, bubbleParams);
                            } catch (Exception ignored) {}
                        }
                        return true;
                    case MotionEvent.ACTION_UP:
                        if (!moved) listener.onBubbleTap();
                        return true;
                    default:
                        return false;
                }
            }
        });
    }

    public void hideBubble() {
        hidePanel();
        if (bubbleShown && bubbleView != null) {
            try { windowManager.removeView(bubbleView); } catch (Exception ignored) {}
            bubbleShown = false;
        }
    }

    public boolean isPanelShown() {
        return panelShown;
    }

    public void showPanel(List<OnDeviceChecker.Issue> issues) {
        if (!canDraw()) return;
        hidePanel();
        panelView = new LinearLayout(context);
        panelView.setOrientation(LinearLayout.VERTICAL);
        panelView.setBackground(rounded(Color.WHITE, 16));
        panelView.setPadding(dp(16), dp(12), dp(16), dp(12));
        panelView.setElevation(dp(8));

        TextView title = new TextView(context);
        title.setText(issues.isEmpty()
            ? "Səhv tapılmadı 🎉"
            : "Yazı təklifləri (" + issues.size() + ")");
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        title.setTextColor(Color.parseColor("#202124"));
        panelView.addView(title);

        TextView privacy = new TextView(context);
        privacy.setText("Yoxlama bu cihazda aparılır, mətn heç yerə göndərilmir.");
        privacy.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        privacy.setTextColor(Color.parseColor("#5f6368"));
        panelView.addView(privacy);

        ScrollView scroll = new ScrollView(context);
        LinearLayout list = new LinearLayout(context);
        list.setOrientation(LinearLayout.VERTICAL);
        for (OnDeviceChecker.Issue issue : issues) {
            list.addView(issueRow(issue));
        }
        scroll.addView(list);
        LinearLayout.LayoutParams scrollParams = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(280));
        panelView.addView(scroll, scrollParams);

        Button close = new Button(context);
        close.setText("Bağla");
close.setOnClickListener(v -> hidePanel());
        panelView.addView(close);

        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
            dp(320), WindowManager.LayoutParams.WRAP_CONTENT, overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.BOTTOM | Gravity.END;
        params.x = dp(12);
        params.y = dp(84);
        try {
            windowManager.addView(panelView, params);
            panelShown = true;
        } catch (Exception ignored) {
            panelShown = false;
        }
    }

    private View issueRow(OnDeviceChecker.Issue issue) {
        LinearLayout row = new LinearLayout(context);
        row.setOrientation(LinearLayout.VERTICAL);
        row.setPadding(0, dp(10), 0, dp(10));

        int color = "spelling".equals(issue.type) ? Color.parseColor("#d93025")
            : "punctuation".equals(issue.type) ? Color.parseColor("#b06000")
            : Color.parseColor("#1a73e8");
        TextView change = new TextView(context);
        change.setText(issue.replacement == null
            ? issue.original
            : issue.original + "  →  " + issue.replacement);
        change.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        change.setTextColor(color);
        row.addView(change);

        TextView why = new TextView(context);
        why.setText(issue.explanationAz);
        why.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        why.setTextColor(Color.parseColor("#3c4043"));
        row.addView(why);

        if (issue.replacement != null) {
            Button fix = new Button(context);
            fix.setText("Düzəlt");
            fix.setOnClickListener(v -> listener.onFix(issue));
            row.addView(fix);
        }
        return row;
    }

    public void hidePanel() {
        if (panelShown && panelView != null) {
            try { windowManager.removeView(panelView); } catch (Exception ignored) {}
        }
        panelShown = false;
        panelView = null;
    }

    public void destroy() {
        hideBubble();
    }
}
