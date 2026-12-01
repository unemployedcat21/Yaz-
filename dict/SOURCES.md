# Yazı — sözlük mənbələri

Bu fayl `npm run build:dict` tərəfindən yenilənir. Son qurulma: 2026-12-01T18:26:56.061Z

Yazının oflayn yazılış yoxlaması yalnız aşağıdakı **yüklənə bilən** mənbələrdən qurulur.
Heç bir mənbə scraping ilə toplanmır; hamısı birbaşa, sənədləşdirilmiş yükləmədir.

| Mənbə | Lisenziya | Nə verir | Say |
| --- | --- | --- | --- |
| [Hunspell Azerbaijani dictionary (az.aff + az.dic)](https://raw.githubusercontent.com/mozillaz/spellchecker/master/dictionaries/) | MPL-2.0 | Stems + affix expansion. Affix chains are depth-limited to keep memory sane. | 38170 stems + 1612110 generated affix forms (depth 3) |
| [LocalDoc Azerbaijani spelling dictionary 2021](https://huggingface.co/datasets/LocalDoc/azerbaijani_spelling_dictionary_2021) | MIT (dataset packaging); headwords from "Azərbaycan dilinin orfoqrafiya lüğəti", 7th ed. 2021 | 83,829 headwords. | 83829 headwords, 51170 new |
| [LocalDoc Azerbaijani word frequency list](https://huggingface.co/datasets/LocalDoc/azerbaijani_words_frequency) | MIT | 80,000 word forms with corpus frequencies. Used to rank suggestions. | 80000 rows, 41016 new |

## Ətraflı

### Hunspell Azerbaijani dictionary (az.aff + az.dic)

- URL: https://raw.githubusercontent.com/mozillaz/spellchecker/master/dictionaries/
- Lisenziya: MPL-2.0
- Lisenziya sənədi: https://raw.githubusercontent.com/mozillaz/spellchecker/master/LICENSE
- Müəllif / tərtibçi: Mozilla Azerbaijan (word list provided by azerdict.com)
- Lokal fayl: `dict/az.aff`, `dict/az.dic`
- Qeyd: Stems + affix expansion. Affix chains are depth-limited to keep memory sane.

### LocalDoc Azerbaijani spelling dictionary 2021

- URL: https://huggingface.co/datasets/LocalDoc/azerbaijani_spelling_dictionary_2021/resolve/main/data/train-00000-of-00001.parquet
- Lisenziya: MIT (dataset packaging); headwords from "Azərbaycan dilinin orfoqrafiya lüğəti", 7th ed. 2021
- Lisenziya sənədi: https://huggingface.co/datasets/LocalDoc/azerbaijani_spelling_dictionary_2021
- Müəllif / tərtibçi: LocalDoc
- Lokal fayl: `dict/az.source-spelling2021.parquet`
- Qeyd: 83,829 headwords.

### LocalDoc Azerbaijani word frequency list

- URL: https://huggingface.co/datasets/LocalDoc/azerbaijani_words_frequency/resolve/main/data/train-00000-of-00001.parquet
- Lisenziya: MIT
- Lisenziya sənədi: https://huggingface.co/datasets/LocalDoc/azerbaijani_words_frequency
- Müəllif / tərtibçi: LocalDoc (derived from the AzTC corpus)
- Lokal fayl: `dict/az.source-freq.parquet`
- Qeyd: 80,000 word forms with corpus frequencies. Used to rank suggestions.

## Yenidən qurma

```bash
npm run build:dict          # yüklə (keşlənir) və yenidən qur
npm run build:dict -- --offline   # yalnız artıq yüklənmiş fayllardan
```

Yüklənmiş xam mənbə faylları `dict/` içində qalır və git-ə daxil edilmir
(`.gitignore`), çünki onlar böyükdür və yenidən yüklənə bilər.

