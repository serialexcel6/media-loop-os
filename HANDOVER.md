# MediaLoop OS — Technical Handover (`HANDOVER.md`)

> **Дата составления:** 2026-12-29 (EET / Kyiv)  
> **Статус передачи:** Приостановка самостоятельной разработки предыдущего агента; действующая production-система, автоматизации, расписания и публикации **не остановлены**.  
> **Примечание о публичности:** Репозиторий `serialexcel6/media-loop-os` является **публичным (Public)**. В данном документе намеренно отсутствуют значения секретов, токены, пароли, персональные данные владельца, внутренние идентификаторы (UUID D1, ID файлов/папок Drive, Chat ID) и приватные данные активного бренда.

---

## Легенда статусов готовности

Во всех разделах документа используется единая шкала фактической верификации:

- **`[реализовано и проверено в production]`** — работает в бою и подтверждено реальными прогонами/публикациями/логами.
- **`[реализовано, но не проверено]`** — код закоммичен в `main`, прошёл юнит-/guard-тесты и задеплоен на Worker, но ещё не прошёл живой суточный/недельный цикл в production.
- **`[частично реализовано]`** — часть контура работает, но есть ограничения, незавершённые ветки или ручные шаги.
- **`[не работает]`** — функциональность сломана, не подключена или даёт ошибочный результат.
- **`[только запланировано]`** — зафиксировано в планах/ROADMAP, но не реализовано в коде.
- **`[неизвестно]`** — нет прямого доступа к проверке текущего live-состояния (например, дашборд Cloudflare/Meta/X/Google Cloud или живой результат после последнего деплоя).

---

## 1. Описание проекта, целей, требований владельца и принципов архитектуры

### 1.1. Миссия и цели
**MediaLoop OS** — автономная полуавтоматическая медиа-операционная система замкнутого цикла (**LOOP**) для одного основателя, управляемая со смартфона через Telegram-бота. Система покрывает полный цикл производства, планирования, дистрибуции и аналитики контента для 6 площадок: **YouTube, TikTok, Instagram, Telegram, Threads, X (Twitter)**.

Контур цикла:
`Signals / Radar → Brain & AI Council (Gemini) → Knowledge Layer (Drive → D1) → Render Server (GitHub Actions) → Human Handoff (Telegram) → Calendar 2.3 Distribution → Analytics & Self-Learning Loop`.

### 1.2. Ключевые требования владельца
1. **Стек строго `$0` обязательных ежемесячных подписок:** никаких платных API и SaaS (именно поэтому X остался ручным после отмены бесплатного тарифа X API в феврале 2026 года).
2. **Управление со смартфона (iPhone) через Telegram:** минимум ручной рутины, понятные кнопки, единый язык интерфейса (`en` / `uk` / `ru` через i18n).
3. **100% английская кодовая база:** в `core/*.py`, `worker/src/*.js` и `brands/_template/*` запрещена кириллица (контролируется CI-тестами); все пользовательские строки вынесены в локали (`core/locales/*.json`, `worker/src/locales/*.js`).
4. **Отделение движка от бренда (Zero Brand Hardcoding):** репозиторий содержит только бренд-агностичный движок и шаблон `brands/_template/`. Реальные бренд-картриджи (`Brand Passport`, `Design Guide`, `Language Rules`, шрифты, референсы каста, музыка) хранятся в приватном Google Drive.
5. **Матрица форматов `T0–T5` + горизонтальный YouTube `L1` (16:9):**
   - `T0` — короткие текстовые посты (Threads, X, Telegram).
   - `T1.1` / `T1.2` — одиночная статичная PNG-карточка (`9:16` + `4:5`), чистая типографика / с нуар-фото.
   - `T2.1` / `T2.2` — 5-слайдовая карусель (`9:16` + `4:5`), чистая / с нуар-фото.
   - `T3` — озвученный мини-фильм 20–25 с (полностью авто: Gemini 2-pass + FLUX + TTS + Whisper + FFmpeg).
   - `T4` — двухголосый диалог/сценка 30–40 с (гибрид Google Flow → авто-монтаж или авто-рендер).
   - `T5` — флагманский мини-фильм 50–90 с раз в 2 недели (гибрид Google Flow → авто-монтаж).
   - `L1` — длинные горизонтальные видео YouTube 16:9 (отделены в аналитике от Shorts; производство пока внешнее/ручное).
6. **«Человеческий» голос бренда в соцсетях (особенно Threads и X):** короткие живые бытовые размышления и провокативные вопросы (80–240 символов), обращение на «ти», ноль воды, ноль хэштегов, ноль «психологического коучинга» и канцелярита.
7. **Режим эксплуатации, а не вечной стройки:** владелец хочет уйти от непрерывного ремонта кода к стабильной работе над качеством контента.

### 1.3. Принципы архитектуры
- **Serverless Control Plane:** Cloudflare Worker (`media-loop-os-hub`, zero npm-зависимостей) + SQLite-база Cloudflare D1 (`media-loop-os-db`, 13 таблиц) + 4 из 5 доступных на Free Tier cron-триггеров.
- **Ephemeral Execution Plane:** GitHub Actions (`ubuntu-latest`, Python 3.12 stdlib + `pillow` + `faster-whisper` + `ffmpeg`) — запускается по `workflow_dispatch` только на время рендера, публикации, аналитики или бекапа.
- **Storage & Knowledge Plane:** приватный Google Drive (`MediaLoop-OS/`).
- **Fail-Closed Publishing:** при ошибке чтения настроек режима публикации система откатывается к `manual`.
- **8 обязательных Loop Interruptions** (зафиксированы в `PROJECT.md`, частично логируются в таблицу `interruptions` D1).

---

## 2. Фактическое текущее состояние системы

| Параметр | Фактическое значение | Статус |
| --- | --- | --- |
| **Последняя версия кода (`main`)** | `v6.7.4` (`STATE.md`, `worker/src/index.js`) | `[реализовано и проверено в production]` (сам факт деплоя) |
| **SHA последнего коммита кода в `main`** | `00d7bd5001c20a386d844c402bc63f70a9e39d75` (`Apply Drive update: stage6-7-4-calendar-tg7-threads2-human-tone.zip`, 2026-12-28 23:06:40Z) | `[реализовано и проверено в production]` |
| **Ветки в GitHub** | Только `main` (`protected: false`). Временные ветки `staging/*` удалены владельцем. | `[реализовано и проверено в production]` |
| **Последний деплой Cloudflare Worker** | Workflow `deploy-worker.yml` run `#183` (`success`, 2026-12-28 23:07:44Z) на SHA `00d7bd5` | `[реализовано и проверено в production]` |
| **Последний прогон CI-тестов** | Workflow `ci-guards.yml` run `#21` (`success`, 2026-12-28 23:08:32Z) на SHA `00d7bd5` (17 Python + 28 Worker JS тестов) | `[реализовано и проверено в production]` |
| **Зеркало кода в Google Drive (`_SYSTEM/repo-mirror/`)** | Обновлено прогоном `stage1-vertical-slice.yml` run `#413` (`success`, 2026-12-28 23:08:09Z) на SHA `00d7bd5` | `[реализовано и проверено в production]` |
| **Боевая верификация изменений `v6.7.3` и `v6.7.4`** | Оба релиза выложены вечером/ночью 2026-12-28 (18:16Z и 23:07Z). Живая суточная волна 2026-12-29 ещё не проверялась. | `[реализовано, но не проверено]` |

### Расхождения между GitHub и Production / документацией
1. **Код `main` vs Cloudflare Worker:** расхождений нет — оба на `v6.7.4` (`00d7bd5`), кроме добавления данного `HANDOVER.md`.
2. **Устаревшая документация в корне репозитория (`[не работает]` / устарело):**
   - `PROJECT.md` и `ROADMAP.md` последний раз обновлялись в `v6.5.2` (описывают Calendar 2.2 и устаревший статус).
   - `README.md` ссылается на Calendar 2.2.
   - `STATE.md` в верхнем описании всё ещё упоминает `Calendar 2.2` и `19:45 alternating TT/IG T0 Stories`, хотя в блоке `Recent Releases` описана `v6.7.4` (Calendar 2.3 без Stories).
   - `core/README.md` устарел со Stage 0 (упоминает несуществующие подпапки `brain/`, `render/`, `publishers/`, KV и Google Sheets).
3. **Секреты GitHub vs Cloudflare Dashboard (`[неизвестно]`):** в `deploy-worker.yml` опциональные секреты заливаются в Worker только если они непустые в GitHub Secrets (`if val:`). Часть токенов (например, Meta/Threads/IG/Tavily) могла настраиваться напрямую в Cloudflare Dashboard — точный список заданных значений в Cloudflare Dashboard из репозитория не виден.
4. **D1-миграция `TEMPLATE_VERSION = 10` (`[реализовано, но не проверено]`):** выполняется лениво при первом вызове `syncCalendarWindow()` (открытие календаря в боте или раскладка `cal_spread`). Пока `syncCalendarWindow` не вызывался после деплоя `#183`, в таблице `settings` всё ещё может быть `calendar_tpl_ver_<brand> = 9`.
5. **Отражение `HANDOVER.md` в Drive `repo-mirror`:** после создания `HANDOVER.md` зеркало на Drive не пересинхронизируется автоматически до следующего ручного вызова `sync_repo_mirror`.

---

## 3. Полная карта архитектуры, модулей, файлов и зависимостей

Всего в `main` до добавления `HANDOVER.md` — **83 объекта** (75 файлов и 8 директорий).

### 3.1. Зависимости
- **Cloudflare Worker (`worker/`):** `0` npm-зависимостей (`worker/package.json` — 73 байта, только `"type": "module"`). Чистый ESM + Web Fetch API + D1 binding (`env.DB`).
- **Python Core (`core/`):** Python 3.12 stdlib (без `requirements.txt`). В GitHub Actions динамически ставятся только:
  - `pillow` (для `render`, `repair`, `full` и `ci-guards.yml`);
  - `faster-whisper` (для видео-тиров `T3–T5`, `t4_assemble`, `t5_assemble`, кэшируется в `~/.cache/pip` и `~/.cache/huggingface`);
  - системные пакеты `ffmpeg` и `fonts-dejavu-core` (для видео-режимов и `remix_music`).

### 3.2. Слой Edge Hub (`worker/`)

| Файл | Размер | Назначение | Статус |
| --- | --- | --- | --- |
| `worker/wrangler.toml` | 0.7 КБ | Конфиг Worker `media-loop-os-hub`, 4 cron-триггера, binding `DB`, `[observability] enabled = true`, `GITHUB_OWNER`/`GITHUB_REPO`. `database_id` подставляется плейсхолдером `__D1_DATABASE_ID__` при деплое. | `[реализовано и проверено в production]` |
| `worker/schema.sql` | 6.4 КБ | Базовая схема 13 таблиц D1 + 3 индекса (`brands`, `jobs`, `approvals`, `interruptions`, `analytics_daily`, `analytics_videos`, `tiktok_accounts`, `competitors`, `competitor_outliers`, `morning_pages`, `settings`, `calendar_slots`, `webhook_dedup`). | `[реализовано и проверено в production]` |
| `worker/src/index.js` | 59.7 КБ | Единая точка входа Worker: HTTP-роутер (24+ внутренних `/api/*` роутов, `/health`, `/privacy`, `/terms`, OAuth callbacks, `/telegram/webhook` с `webhook_dedup`), Telegram-команды и callback-роутинг, 4 cron-фазы (`scheduled()`). | `[реализовано и проверено в production]` |
| `worker/src/calendar.js` | **200.8 КБ** | **Крупнейший god-file системы.** `DEFAULT_TEMPLATE` (v10), `syncCalendarWindow()`, `generateSlotContent()`, `runCalendarReminders()`, `repackUnpublishedCalendar()`, `runWeeklyAdaptiveTiming()`, `runWeeklyPlaybookUpdate()`, `runMorningTrendScout()`, `computeTierPerformance()`, `cal_spread`, `cal_pick_vid`, все UI-экраны и callback-и календаря. | `[частично реализовано]` (ядро работает; правки `v6.7.3`–`v6.7.4` не проверены в бою) |
| `worker/src/analytics.js` | 62.2 КБ | `/analytics` (6 вкладок платформ + блок YouTube `L1`), `/council`, `/strategy`, `/log_tt`, `/set_tg_channel`, синк TG-аналитики, 14-дневные хуки, `upsertAnalytics()`. | `[реализовано и проверено в production]` |
| `worker/src/vault.js` | 55.3 КБ | Хранилище (полки, `/vault`, `/ideas`, `/trash`), `/schedule`, `/fix`, `/fix_voice`, `/fix_scene`, legacy `runScheduledPublications()` (авто-диспатч `only=all` отключён в пользу `calendar.js`). | `[реализовано и проверено в production]` |
| `worker/src/competitors.js` | 45.4 КБ | `/competitors`, `/add_comp`, `/del_comp`, сканер TG-каналов (`t.me/s/`), Threads-радар (Tavily + Gemini), разделение измеренных outliers и веб-идей. | `[реализовано и проверено в production]` |
| `worker/src/pitch.js` | 40.0 КБ | `/new`, выбор тира `T1.1`–`T5`, голос, генерация питча, рендер, approve/reject, `retry_ig`/`retry_tt`, меню правок `edit_menu`, блокировка stale-approve. | `[реализовано и проверено в production]` |
| `worker/src/reports.js` | 31.3 КБ | `buildMorningPage()`, `buildLimitsReport()` (факт vs ~оценка vs референс), `checkSystemHealthAlerts()`, меню и команды режимов публикации (`/yt_mode`, `/tt_mode`, IG/TG/TH/X). | `[реализовано и проверено в production]` |
| `worker/src/signals.js` | 24.8 КБ | `/signals`, Eternal Topic Ledger (бан использованных тем + разрешение сиквелов для вирусных хитов), `cleanStalePitches()`. | `[реализовано и проверено в production]` |
| `worker/src/threads.js` | 22.5 КБ | Meta Threads OAuth2 (подписанный SHA-256 state), публикация TEXT / IMAGE / CAROUSEL с опросом статуса контейнера и ретраем, синк аналитики. | `[реализовано и проверено в production]` |
| `worker/src/instagram.js` | 18.8 КБ | Instagram Graph API: `publishInstagramMedia()` (REELS / CAROUSEL / IMAGE / STORIES), `finishInstagramContainer()`, `is_ai_generated` (с откатом) + `cover_url`/`thumb_offset` (`v6.7.3`), синк Insights. | `[частично реализовано]` (Reels/Stories проверены до `v6.7.2`; AI-метка и обложка `v6.7.3` не проверены в бою) |
| `worker/src/queue.js` | 18.5 КБ | Устаревший модуль очереди до Календаря 2.0 (частично перенаправлен на `calendar.js`, остаётся в коде). | `[частично реализовано]` (legacy) |
| `worker/src/tiktok.js` | 17.6 КБ | TikTok OAuth2 (Login Kit), хранение и обновление токенов в `tiktok_accounts`, юридические страницы `/privacy` и `/terms`, `/tiktok*.txt` верификация домена. | `[реализовано и проверено в production]` |
| `worker/src/brands.js` | 8.5 КБ | `/brand`, `/sync_brands`, переключение `active_brand`, чтение и сохранение профилей брендов в D1. | `[реализовано и проверено в production]` |
| `worker/src/telegram.js` | 5.8 КБ | Обёртка `tgApi()`, `dispatchWorkflow()` (принимает HTTP 200/204), `getKyivDateParts()` (DST-aware EET/EEST), `recordInterruption()`, клавиатура и меню. | `[реализовано и проверено в production]` |
| `worker/src/x.js` | 4.7 КБ | Чтение аналитики X API v2 (при наличии `X_BEARER_TOKEN` и `X_USERNAME`). Автопостинг в X отсутствует. | `[неизвестно]` (зависит от наличия платных кредитов X API) |
| `worker/src/i18n.js` + `locales/{en,uk,ru,index}.js` | 232.9 КБ | Локализация интерфейса Worker на `en`/`uk`/`ru`, `langPromptName()`, `fmtNum()`, списки стоп-слов. | `[реализовано и проверено в production]` |
| `worker/src/tavily.js` | 4.0 КБ | Клиент Tavily Search API с трекингом бесплатного лимита 1 000/мес в D1 (инкремент только при успешном HTTP). | `[реализовано и проверено в production]` |
| `worker/src/uk_purity.js` | 1.7 КБ | Формирование правила чистоты языка для промптов на базе `language_rules` из бренда. | `[реализовано и проверено в production]` |
| `worker/tests/v59_guards.test.mjs` | 43.7 КБ | 28 регрессионных и поведенческих тестов (Node built-in `node:test`). | `[реализовано и проверено в production]` |

### 3.3. Слой Media & Execution Engine (`core/`)

| Файл | Размер | Назначение | Статус |
| --- | --- | --- | --- |
| `core/__init__.py` | 0.5 КБ | **Временный хук на импорт пакета:** перехватывает `sys.argv` при наличии `sync_repo_mirror` и запускает `core.repo_mirror.sync_repo_mirror()`. Техдолг — должен быть обычным `--mode` в `pipeline.py`. | `[реализовано и проверено в production]` (костыль) |
| `core/pipeline.py` | 80.0 КБ | Главный CLI-оркестратор (`python3 -m core.pipeline`, 19 режимов `--mode`: `pitch`, `render`, `repair`, `remix_music`, `review_preview`, `t4_kit`, `t4_assemble`, `t5_kit`, `t5_assemble`, `sync_brands`, `sync_analytics`, `sync_competitors`, `discover_competitors`, `weekly_strategy`, `breakout_hunter`, `breakout_council`, `agent_report`, `d1_backup`, `full`). | `[реализовано и проверено в production]` |
| `core/brain.py` | 70.1 КБ | Генератор сценариев (Gemini 2-pass с failover моделей через `x-goog-api-key`), YT Shorts 1-second hook gate, `_sanitize_youtube_title()`, подбор SFX из полного каталога (до 120 файлов). | `[реализовано и проверено в production]` |
| `core/strategist.py` | 58.8 КБ | 5-агентный AI Council (3 раунда дебатов), диагностика удержания (раздельно Shorts vs YouTube `L1`), сохранение `LIVE_Council.md` и `weekly_strategy:<brand>`. | `[реализовано и проверено в production]` (часто ловит 429/503 на Gemini Free Tier) |
| `core/gdrive.py` | 49.9 КБ | Google Drive API v3 (OAuth refresh), структура `MediaLoop-OS/`, upsert файлов, `parse_brand_passport()`, выдача/отзыв временных публичных прав (`anyone/reader`), двойная выгрузка Master + `[NoMusic].mp4`. | `[реализовано и проверено в production]` |
| `core/critic.py` | 49.3 КБ | Редакционный контроль (3 ревьюера), программный аудит `.ass`-субтитров, авто-полировка текста при сохранении режиссёрских метаданных. | `[реализовано и проверено в production]` |
| `core/render.py` | 48.3 КБ | FFmpeg-сборка 1080×1920, субтитры `.ass` (`TV.709`, `#0E0F11`, `#D4B483`), микширование музыки и SFX (`loudnorm`, `riser`, точные `beat_durs`), QA-проверки (`volumedetect` peak + `mean_volume`, `blackdetect`). | `[реализовано и проверено в production]` |
| `core/telegram_handoff.py` | 42.7 КБ | Отправка превью, карточек одобрения, Publish Kit (с двойными ссылками Master + NoMusic) и алертов в Telegram. | `[реализовано и проверено в production]` |
| `core/cards.py` | 38.1 КБ | Pillow-рендер статичных карточек (`T1.1`/`T1.2`) и 5-слайдовых каруселей (`T2.1`/`T2.2`) в двух форматах `9:16` и `4:5` с нуар-блендингом. | `[реализовано и проверено в production]` |
| `core/subtitles.py` | 37.2 КБ | 3-слойное выравнивание субтитров (`faster-whisper` → Gemini Audio → FFmpeg `silencedetect`), очистка галлюцинаций Whisper, диалоговое выравнивание `SpeakerA`/`SpeakerB`. | `[реализовано и проверено в production]` |
| `core/publish.py` | 36.4 КБ | Stage 2 публикатор (`--job-id`, `--only`, `--slot-id`): YouTube Shorts, TikTok Inbox, Instagram Reels/Stories (через Worker + временный Drive-мост), Telegram Video. Финализирует слот через `/api/calendar/slots/finalize-by-job`. | `[частично реализовано]` (базовые фиксы проверены 28.12; правки `v6.7.3` не проверены в бою) |
| `core/analytics.py` | 28.5 КБ | Сбор YouTube Data API v3 + YouTube Analytics API v2, отделение `L1` (16:9) от Shorts, сборка `LIVE_Analytics.md`, отправка в Worker `/api/analytics/sync`. | `[реализовано и проверено в production]` |
| `core/tiktok_analytics.py` | 28.3 КБ | TikTok Display API v2 + парсер ручных экспортов TikTok Studio `.zip`/`.csv` из `06-ANALYTICS/inbox/`. | `[частично реализовано]` (API не даёт retention/saves; CSV-инбокс требует ручной загрузки) |
| `core/tts.py` | 27.4 КБ | Gemini 3.8 TTS (одноголосый и 2-голосый диалог `stitch_dialogue_wavs`, 7 голосов). | `[реализовано и проверено в production]` |
| `core/drive_cleanup.py` | 23.2 КБ | Безопасная авто-уборка Drive (`dry_run` / `apply`): архивация завершённых мастеров в `_PUBLISHED/`, очистка `03-SOURCES/`, `05-FLOW-INBOX/` и старых `applied_*.zip` (keep 3) с 7-дневным cooldown; `02-MASTERS/` не удаляется. | `[частично реализовано]` (dry-run и архив ZIP проверены; автоматическое удаление `03-SOURCES/` требует подтверждения на живых данных) |
| `core/competitors.py` | 18.9 КБ | YouTube-анализатор конкурентов и Micro-Channel Breakout Hunter. | `[реализовано и проверено в production]` |
| `core/visuals.py` | 13.9 КБ | Генерация кадров через Cloudflare Workers AI (FLUX), санитизация промптов и анти-повтор композиций (`enforce_scene_prompt_diversity`). | `[реализовано и проверено в production]` |
| `core/brand_loader.py` | 9.6 КБ | Загрузка активного бренд-профиля из Worker API или локального `brands/` фолбэка. | `[реализовано и проверено в production]` |
| `core/repo_mirror.py` | 8.6 КБ | Инкрементальное зеркалирование всех текстовых файлов репо в `MediaLoop-OS/_SYSTEM/repo-mirror/` с `_MANIFEST.json.txt`. | `[реализовано и проверено в production]` |
| `core/tiktok_publish.py` | 8.3 КБ | TikTok Content Posting API (Inbox / Drafts, чанковая загрузка), обработка `PROCESSING_UPLOAD` с `publish_id`. | `[реализовано и проверено в production]` |
| `core/uk_purity.py` | 7.2 КБ | Парсер динамических правил чистоты языка из Drive `01-BRAND/Language Rules` и аудит текстов. | `[реализовано и проверено в production]` |
| `core/i18n.py` + `core/locales/{en,uk,ru}.json` | 73.3 КБ | Интернационализация Python-модулей (`t()`, `lang_label()`, многоязычные парсеры CSV/голосов/стоп-слов). | `[реализовано и проверено в production]` |
| `core/youtube_pub.py` | 3.0 КБ | Resumable upload видео на YouTube Data API v3. | `[реализовано и проверено в production]` |
| `core/http_retry.py` | 2.2 КБ | Retry-обёртка для HTTP-запросов (используется не везде — см. раздел 10). | `[реализовано и проверено в production]` |
| `core/test_v59_guards.py` | 37.3 КБ | 17 Python unit- и сценарных тестов (`unittest`). | `[реализовано и проверено в production]` |

### 3.4. Взаимодействие компонентов (потоки данных)
1. **Owner → Worker:** Telegram Webhook (`POST /telegram/webhook`, проверка `X-Telegram-Bot-Api-Secret-Token`, дедупликация в `webhook_dedup`).
2. **Worker → GitHub Actions:** `dispatchWorkflow()` вызывает GitHub REST API `workflow_dispatch` с `GH_DISPATCH_TOKEN` для `stage1-vertical-slice.yml`, `stage2-publish.yml` или `apply-drive-update.yml`.
3. **GitHub Actions → Worker:** внутренние запросы с заголовком `X-Worker-Secret` к `/api/jobs/*`, `/api/brands/*`, `/api/settings/*`, `/api/analytics/*`, `/api/strategy/*`, `/api/instagram/*`, `/api/threads/*`, `/api/calendar/slots/finalize-by-job`, `/api/interruptions`, `/api/backup/export`.
4. **GitHub Actions → Google Drive:** загрузка мастеров/исходников, чтение `01-BRAND/`, `04-MUSIC/`, `06-ANALYTICS/inbox/`, временный public-мост для IG Reels, загрузка бекапов D1 и зеркала кода.

---

## 4. Инфраструктура и внешние интеграции

### 4.1. Cloudflare Workers & D1
- **Worker:** `media-loop-os-hub` (`compatibility_date = "2026-12-01"`, `[observability] enabled = true`).
- **D1 Database:** `media-loop-os-db` (binding `DB`, 13 таблиц: `brands`, `jobs`, `approvals`, `interruptions`, `analytics_daily`, `analytics_videos`, `tiktok_accounts`, `competitors`, `competitor_outliers`, `morning_pages`, `settings`, `calendar_slots`, `webhook_dedup`).
- **Cron Triggers (4 из 5 лимита Free Tier):**
  - `*/5 * * * *` — `runCalendarReminders()`, legacy `runScheduledPublications()`, self-healing catch-up утреннего брифинга (07:00–14:00 Kyiv).
  - `30 4 * * *` (06:30 EET / 07:30 EEST) — Phase 1A: синк аналитики TG/IG/Threads/X + диспатч `sync_analytics` (YouTube + TikTok) в GitHub Actions.
  - `40 4 * * *` (06:40 EET / 07:40 EEST) — Phase 1B: сканер конкурентов TG/Threads; по Пн/Чт диспатч `weekly_strategy` (AI Council); по Вс диспатч `d1_backup`.
  - `0 5 * * *` (07:00 EET / 08:00 EEST) — Phase 2: по Пн `runWeeklyAdaptiveTiming` + `runWeeklyPlaybookUpdate`; ежедневно `deliverMorningBriefing` + `checkSystemHealthAlerts`.

### 4.2. GitHub Actions Workflows (5 файлов в `.github/workflows/`)
| Workflow | Триггер | Назначение | Таймаут |
| --- | --- | --- | --- |
| `ci-guards.yml` | `push` на `main`, `workflow_dispatch` | Прогон `core/test_v59_guards.py` и `worker/tests/v59_guards.test.mjs`. **Деплой не запускает.** | 10 мин |
| `deploy-worker.yml` | `workflow_dispatch` | Прогон JS-тестов → `wrangler@4` → `worker/schema.sql` + 17 `ALTER TABLE` → `wrangler deploy` → заливка секретов в Worker → `setWebhook` в Telegram. | 10 мин |
| `apply-drive-update.yml` | `workflow_dispatch` | Скачивает `.zip` из Drive `_SYSTEM/updates/`, распаковывает по белому списку, прогоняет Python + JS тесты, атомарно пушит в `main`, архивирует `.zip` в `_SYSTEM/archive/`, при `deploy_worker=true` запускает `deploy-worker.yml`. | 15 мин |
| `stage1-vertical-slice.yml` | `workflow_dispatch` | Запуск `core.pipeline` (19 режимов). Concurrency по `(brand, mode, job_id)`. Уведомляет Telegram при `failure() \|\| cancelled()`. | 20 мин |
| `stage2-publish.yml` | `workflow_dispatch` | Запуск `core.publish` (`job_id`, `only`, `slot_id`). Concurrency по `(job_id, only)`. | 15 мин |

### 4.3. Структура Google Drive (`MediaLoop-OS/`)
- `_SYSTEM/updates/` — входящие `.zip`-патчи для `apply-drive-update.yml`.
- `_SYSTEM/archive/` — применённые `applied_*.zip` (хранятся 3 последних при очистке).
- `_SYSTEM/backups/` — дампы D1 (`d1-backup-YYYY-MM-DD.json`, секреты и `preview_thumb_b64` вырезаны).
- `_SYSTEM/repo-mirror/` — текстовая копия репозитория (`.txt`) + `_MANIFEST.json.txt`.
- `_SYSTEM/shared-music/` — общая музыкальная библиотека (не используется активно).
- `PROJECTS/<brand_slug>/01-BRAND/` — `Brand Passport`, `Design Guide`, `Language Rules` (Google Docs), `fonts/`, `cast/`.
- `PROJECTS/<brand_slug>/02-MASTERS/YYYY-MM/` (+ `_PUBLISHED/`) — готовые мастера (Master MP4, `[NoMusic].mp4`, 9:16 и 4:5 PNG).
- `PROJECTS/<brand_slug>/03-SOURCES/YYYY-MM/` — исходники рендера (сцены, `voice.wav`, `subtitles.ass`, `script.json`, `stem_nomusic.mp4`).
- `PROJECTS/<brand_slug>/04-MUSIC/` — папки `dark/`, `calm/`, `tension/`, `sfx/` (34 трека + 62 SFX; `t5/` удалена в `v6.5.5`).
- `PROJECTS/<brand_slug>/05-FLOW-INBOX/` — входящие клипы Google Flow для сборки `T4`/`T5`.
- `PROJECTS/<brand_slug>/06-ANALYTICS/` — `LIVE_Analytics.md`, `LIVE_Council.md`, дневные снапшоты, `inbox/` (для ручных TikTok Studio `.zip`/`.csv`), `processed/`.

### 4.4. Внешние API и интеграции
- **Google Gemini API** (LLM + Gemini 3.8 TTS), **Google Drive API v3**, **YouTube Data API v3**, **YouTube Analytics API v2**.
- **Cloudflare Workers AI (FLUX)** — генерация изображений для `T1.2`, `T2.2`, `T3`.
- **Telegram Bot API** — управление, уведомления, автопостинг в канал.
- **TikTok Login Kit / Display API v2 / Content Posting API (Inbox)**.
- **Meta Instagram Graph API** (Reels, Carousels, Stories, Insights) и **Meta Threads API** (OAuth, Text/Image/Carousel, Insights).
- **X API v2** (только попытка чтения аналитики при наличии токена; платная модель).
- **Tavily Search API** (живой веб-поиск для трендов/конкурентов) + опциональные стоки **Pexels / Pixabay / Unsplash** (для фото к текстовым постам Telegram).

---

## 5. Секреты и переменные окружения (без значений)

> **Ни один секрет не хранится в коде репозитория.** Все значения хранятся в **GitHub Actions Secrets**, **Cloudflare Worker Secrets** (синхронизируются через `deploy-worker.yml`) и частично в таблице D1 `settings` / `tiktok_accounts` (OAuth-токены).

| Имя | Где хранится | Обязателен | Назначение |
| --- | --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | GitHub Secrets | Да | Деплой Worker, D1-миграции, вызовы Cloudflare FLUX из `core/visuals.py`. |
| `CLOUDFLARE_ACCOUNT_ID` | GitHub Secrets | Да | Идентификатор аккаунта Cloudflare (Wrangler, FLUX, генерация `TELEGRAM_WEBHOOK_SECRET`). |
| `TELEGRAM_BOT_TOKEN` | GitHub → Worker Secrets | Да | Токен Telegram-бота (webhook, меню, автопостинг в TG-канал). |
| `TELEGRAM_CHAT_ID` | GitHub → Worker Secrets | Да | Личный чат владельца (единый авторизованный `actor_chat_id` для бота). |
| `TELEGRAM_WEBHOOK_SECRET` | Вычисляется в `deploy-worker.yml` → Worker Secret | Да | SHA-256 от `TELEGRAM_BOT_TOKEN:CLOUDFLARE_ACCOUNT_ID:medialoop` (48 символов), защита `/telegram/webhook`. |
| `TG_CHANNEL_ID` / `TELEGRAM_CHANNEL_ID` | GitHub → Worker Secrets (+ D1 `settings`) | Опц. | ID Telegram-канала для автопостинга (**техдолг:** исторический дубль двух имён переменной). |
| `WORKER_URL` | GitHub Secrets | Да | URL развёрнутого Worker для вызовов из GitHub Actions. |
| `WORKER_PUBLIC_URL` | Вычисляется в `deploy-worker.yml` → Worker Secret | Да | Публичный URL Worker для OAuth redirect URI (TikTok/Threads). |
| `WORKER_API_SECRET` | GitHub → Worker Secrets | Да | Единый общий секрет (`X-Worker-Secret`) для всех 24+ внутренних `/api/*` эндпоинтов. |
| `GH_DISPATCH_TOKEN` | GitHub → Worker Secrets | Да | GitHub PAT для `workflow_dispatch` из Worker и пуша из `apply-drive-update.yml`. |
| `GEMINI_API_KEY` | GitHub → Worker Secrets | Да | Ключ Google AI Studio (LLM + TTS). |
| `GOOGLE_CLIENT_ID` | GitHub Secrets | Да | OAuth2 Client ID (Google Cloud, статус `In production`). |
| `GOOGLE_CLIENT_SECRET` | GitHub Secrets | Да | OAuth2 Client Secret. |
| `GOOGLE_REFRESH_TOKEN` | GitHub Secrets | Да | Бессрочный OAuth refresh token со скоупом `drive`. |
| `YT_REFRESH_TOKEN` | GitHub Secrets | Да | Бессрочный OAuth refresh token со скоупами `youtube.upload`, `youtube.readonly`, `yt-analytics.readonly`. |
| `YOUTUBE_REFRESH_TOKEN` | GitHub Secrets (legacy) | Нет | Устаревший fallback-дубль в `stage2-publish.yml` / `core/publish.py` — можно удалить. |
| `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` | GitHub → Worker Secrets | Опц. | Ключи TikTok Developer App (OAuth-токены пользователя хранятся в D1 `tiktok_accounts`). |
| `INSTAGRAM_ACCESS_TOKEN` | GitHub → Worker Secrets (или CF Dashboard) | Опц. | Long-lived токен Instagram Graph API (вынесен строго в Secret с v5.4.4). |
| `THREADS_ACCESS_TOKEN`, `THREADS_APP_ID`, `THREADS_APP_SECRET` | GitHub → Worker Secrets (+ D1 `settings` `th_oauth_<brand>`) | Опц. | Доступ и OAuth для Meta Threads. |
| `TAVILY_API_KEY` | GitHub → Worker Secrets | Опц. | Веб-поиск трендов и конкурентов (1 000/мес free). |
| `X_BEARER_TOKEN`, `X_USERNAME` | GitHub → Worker Secrets | Опц. | Только чтение аналитики X (если пополнены кредиты X API). |
| `PEXELS_API_KEY`, `PIXABAY_API_KEY`, `UNSPLASH_ACCESS_KEY` | GitHub → Worker Secrets | Опц. | Подбор фоновых фото для текстовых `telegram/post`. |
| `DEFAULT_UI_LANG` | GitHub → Worker Secrets | Опц. | Язык интерфейса по умолчанию (`en`/`uk`/`ru`; также хранится в D1 `settings.ui_lang`). |
| `GITHUB_OWNER`, `GITHUB_REPO`, `DEFAULT_BRAND`, `DEFAULT_VOICE` | `worker/wrangler.toml` `[vars]` | Да | Несекретные переменные окружения Worker. |

---

## 6. Порядок разработки, тестирования, деплоя, миграций, бекапа и отката

### 6.1. Порядок разработки и тестирования
1. Все изменения кода вносятся через feature/staging-ветку или PR в `main`.
2. **Обязательные проверки до пуша в `main`:**
   - Синтаксис Python: `python3 -m py_compile core/*.py`
   - Синтаксис Worker JS: `node --check worker/src/*.js`
   - Guard-тесты Python: `python3 -m unittest core/test_v59_guards.py -v` (требуется `pillow`; проверяет инварианты, отсутствие кириллицы в `core/*.py` и `brands/_template/*`, `STATE.md < 50` строк и совпадение версии)
   - Guard-тесты Worker: `node --test worker/tests/v59_guards.test.mjs` (проверяет 18/18 модулей `worker/src/*.js` на 0 кириллицы, `OS_VERSION == STATE.md`, поведенческие сценарии).
3. При каждом пуше в `main` автоматически запускается `.github/workflows/ci-guards.yml`.
4. **Важно про изменение `.github/workflows/*.yml`:** требует PAT со скоупом `workflow`; без него пуш workflow-файлов через API вернёт `403`.

### 6.2. Два способа деплоя
- **Способ А (прямой GitHub):** коммит/мерж в `main` → дождаться зелёного `ci-guards.yml` → вручную запустить `workflow_dispatch` для `.github/workflows/deploy-worker.yml` (если менялся `worker/`).
- **Способ Б (через Google Drive — кнопка `/update_os` в боте):** загрузить `.zip` в `MediaLoop-OS/_SYSTEM/updates/` → запустить `apply-drive-update.yml` (`deploy_worker=true`). Апдейтер распаковывает только белый список путей (`worker/`, `core/`, `brands/_template/`, `.github/workflows/`, `README.md`, `PROJECT.md`, `ROADMAP.md`, `STATE.md`), прогоняет оба набора тестов, атомарно пушит в `main`, переносит `.zip` в `_SYSTEM/archive/applied_*.zip` и триггерит `deploy-worker.yml`.
- **Обновление зеркала кода:** при необходимости запустить `stage1-vertical-slice.yml` с `mode=sync_brands`, `topic=sync_repo_mirror` (или `sync_repo_mirror_force`).

### 6.3. Миграции D1
- **Таблицы и колонки:** при каждом запуске `deploy-worker.yml` выполняется `wrangler d1 execute ... --file=worker/schema.sql`, затем цикл из 17 сырых `ALTER TABLE ... ADD COLUMN` (ошибка `duplicate column name` подавляется). Это **техдолг** — штатные `wrangler d1 migrations` не используются.
- **Миграции шаблона календаря:** версионируются ключом `calendar_tpl_ver_<brand>` в таблице `settings` (текущая `TEMPLATE_VERSION = 10`). Запускаются лениво внутри `syncCalendarWindow()`.

### 6.4. Резервное копирование и откат
- **Резервное копирование D1 (`[реализовано и проверено в production]`):**
  - Автоматически каждое воскресенье в `04:40 UTC` (`mode=d1_backup`, `topic=weekly_d1_backup`) или вручную командой `/backup` в боте.
  - Вызывает `GET /api/backup/export` (лимит 2 000 строк на таблицу за запрос, без пагинации на клиенте — риск при росте БД), сохраняет `d1-backup-YYYY-MM-DD.json` в `MediaLoop-OS/_SYSTEM/backups/`.
  - При бекапе также отзываются права `anyone/reader` у старых PNG архивных/удалённых задач и (в `weekly_d1_backup`) запускается `drive_cleanup.py`.
- **Откат кода и Worker (`[частично реализовано]` — ручная процедура):**
  1. `git revert <commit_sha>` в `main` (или откат файлов до предыдущего стабильного SHA).
  2. Запустить `deploy-worker.yml` на `main` (Worker откатится; однако добавленные `ALTER TABLE` колонки D1 и уже применённый `calendar_tpl_ver_<brand>` автоматически назад не откатятся).
  3. Для отката данных D1 автоматического restore-скрипта **нет** (`[только запланировано]`) — восстановление возможно только вручную SQL-импортом из JSON-бекапа `_SYSTEM/backups/`.

---

## 7. Подробное описание календаря (`worker/src/calendar.js`)

### 7.1. Шаблон расписания (`Calendar 2.3`, `TEMPLATE_VERSION = 10`) `[реализовано, но не проверено]`
Таймзона расчёта слотов — `Europe/Kyiv` (DST-aware через `getKyivDateParts`, хранение в D1 в `scheduled_utc` ISO-8601).

Еженедельная матрица (`DEFAULT_TEMPLATE`, 56 слотов/неделю):
- **Threads (`11:30` и `20:30` ежедневно, 14/нед):** `threads/text [t0]` — 100% авто.
- **Telegram (`19:00` ежедневно, 7/нед):** `telegram/post [t0]` — 100% авто. Дополнительно при раскладке `cal_spread` в Telegram попадают все медиа (`photo` в `19:15`, `carousel` в `19:15`, `video` в `19:30`), а для новых YouTube `L1` (16:9) в `syncCalendarWindow` создаётся анонс со ссылкой на `18:00`.
- **TikTok (`19:25` ежедневно, 7/нед):** Пн `video [t3]`, Вт `carousel [t2]`, Ср `photo [t1]`, Чт `video [t4]`, Пт `carousel [t2_1]`, Сб `photo [t1_1]`, Вс `video [t5_alt]`.
- **Instagram (`19:30` ежедневно, 7/нед):** Пн `reels [t1_1]`, Вт `reels [t3]`, Ср `carousel [t2]`, Чт `reels [t1]`, Пт `reels [t4]`, Сб `carousel [t2_1]`, Вс `reels [t5_alt]`.
- **YouTube Shorts (`19:35` ежедневно, 7/нед):** Пн `shorts [t1]`, Вт `shorts [t1_1]`, Ср `shorts [t3]`, Чт `shorts [t1]`, Пт `shorts [t1_1]`, Сб `shorts [t4]`, Вс `shorts [t5_alt]`.
- **X (`19:40` ежедневно, 7/нед):** `x/text [t0]` — ручной с автоподготовкой текста за 15 мин.
- **Stories (`19:45`):** удалены из `DEFAULT_TEMPLATE` в `v6.7.4` (0 слотов).
- `t5_alt` автоматически разрешается в `t5` на чётных ISO-неделях и `t4` на нечётных (`resolveTemplateTier`).

### 7.2. Синхронизация окна (`syncCalendarWindow`)
1. Имеет in-memory throttle 15 минут (`_lastSyncTs`, сбрасывается при `force: true` или рестарте изолята Worker).
2. Авто-архивирует `jobs` в `published`, если по `job_id` есть опубликованные слоты и `0` активных (`ready`, `draft`, `publishing`).
3. Переводит просроченные (>15 мин) пустые слоты (`status='empty'`) в `skipped`, чтобы не копить «красный долг».
4. Выполняет ленивую миграцию старых `jobs.status='scheduled'` (кроме вызова с `skipLegacyMigrate: true`).
5. При `curVer < 10` перезаписывает шаблон в `settings` и удаляет будущие пустые слоты старого шаблона (вкл. пустые Stories и `x/image`, `x/video`), **не трогая** `ready` и `published`.
6. Материализует слоты на 7 дней вперёд (в `v6.7.4` добавлен `sameDayTplCount` + 2-часовое окно, чтобы `threads/text` на `11:30` и `20:30` больше не схлопывались).
7. Проверяет `analytics_videos` на свежие (7 дней) YouTube `L1` и создаёт для них слот `yt_l1_crosspost` в Telegram.

### 7.3. Раскладка, перенос, удаление и восстановление
- **Раскладка (`cal_spread`):** раскладывает готовый `job` по площадкам (TT/IG/YT — с разносом по дням и строгим лимитом 1 main-feed пост/день; Telegram — в тот же/следующий день `sameDayAuto: true`).
- **Перераскладка (`repackUnpublishedCalendar` / `cal_repack`):** делает снапшот всех `ready`/`draft`, удаляет неопубликованные (`empty`/`ready`/`draft`), материализует свежее окно, затем заново раскладывает без дублей. **Ограничение:** если `job` уже помечен `published` или у него совпадает пара `(job_id, platform)`, слот отбрасывается.
- **Удаление / пропуск слота:** перевод в `skipped` или очистка привязки (`cal_clear_job`). Ранее был баг с потерей возврата `jobs.status` в `vaulted` — требуется проверка всех веток удаления (см. раздел 14).
- **Восстановление публикаций:** при сбое Stage 2 слот **не откатывается** обратно в `ready` (чтобы не было 5-минутного цикла дублей — фикс `563e353`). Он остаётся в `dispatched` с `reminder_sent = 1`, и владелец может вручную нажать кнопку повторной публикации (`cal_pub_now`) или отметить вручную (`cal_done`).

### 7.4. Статусы слотов (`calendar_slots.status`) и защита от дублирования
- Жизненный цикл: `empty` → `draft` (во время автогенерации или черновика) → `ready` → `publishing` (атомарный claim-лок) → `dispatched` (ушло в GitHub Actions / TikTok Inbox) → `published` (подтверждено квитанцией с `external_id`) | `skipped`.
- **Защита от дублей:**
  1. Атомарный `UPDATE ... WHERE status = 'ready'` с проверкой `changes > 0` перед отправкой.
  2. `isMainFeedSlot()` — максимум 1 основной пост в день на TikTok, Instagram и X.
  3. `cal_pick_vid` фильтрует `media_missing`/`broken_link`, внешние квитанции (`tiktok_publish_id`, `instagram_media_id`, `youtube_video_id`, `threads_post_id`) и живые заголовки из `analytics_videos`.
  4. `core/publish.py` перед загрузкой в TT/YT сверяет нормализованный заголовок с `analytics_videos`.
  5. Автогенерация `T0` (`generateSlotContent` + `runCalendarReminders`) сверяет первые 18–24 нормализованных символа с публикациями за последние 14 дней (`isDupAuto`).

---

## 8. Социальные площадки: режимы, возможности, ограничения и проблемы

| Площадка | Текущий режим в D1 | Поддерживаемые режимы | Фактические возможности | Ограничения API и известные проблемы | Статус |
| --- | --- | --- | --- | --- | --- |
| **Telegram** | `auto` | `auto` / `manual` | Автопостинг `post` (текст + стоковое фото при наличии ключа), `photo` (4:5 PNG), `carousel` (альбом 4:5), `video` (через Stage 2 `core/publish.py`), авто-анонсы YT `L1` со ссылкой. Синк просмотров через парсинг `t.me/s/`. | `video` требует `job_id` и прогона Stage 2 (задержка 1–2 мин). `photo`/`carousel` требуют валидных публичных 4:5 URL. Авто-анонсы YT `L1` и сетка 7/7 — не проверены в бою. | `[реализовано и проверено в production]` (база); `[реализовано, но не проверено]` (7/7 и `L1`) |
| **Threads** | `auto` | `auto` / `manual` | Автопостинг `TEXT` (11:30 и 20:30), `IMAGE`, `CAROUSEL` через Meta Threads API с polling контейнера и ретраем `The requested resource does not exist`. Синк Insights. | OAuth-токен требует периодического обновления. В `v6.7.4` починен баг пропажи слота 20:30, добавлена привязка к IG и новый «человеческий» промпт — **ещё не проверено в production**. `signThreadsState()` не fail-closed при пустых секретах. | `[частично реализовано]` (`11:30` проверено; `20:30` + IG-связка + тон — не проверено) |
| **Instagram** | `auto` | `auto` / `manual` (в коде fail-closed default `manual`) | Автопостинг Reels (`T3–T5`) через временный авто-отзываемый Drive-мост, Carousels (`T2.1/T2.2`), авто-репост Reels → Stories (только если длительность `<= 59s`). `T1.1/T1.2` и `T0` Stories — ручные (гибрид Варианта Б). Синк Insights. | Лимит Stories API — 60с (более длинные ролики пропускаются с заметкой). В `v6.7.3` добавлены `is_ai_generated=true` (с откатом при отказе Meta) и `cover_url`/`thumb_offset` (~2с) — **не проверены в production**. Нет авто-алерта за 7 дней об истечении токена (токен в Secret без `expires_at`). | `[частично реализовано]` (Reels работают; `is_ai_generated` и `cover_url`/`thumb_offset` не проверены) |
| **TikTok** | `inbox` | `inbox` / `inbox_draft` / `manual` | Загрузка видео (`T3–T5`) в черновики/Inbox через TikTok Content Posting API (чанками). `T1`/`T2` — ручные по напоминалке (с двойными ссылками Master + NoMusic). Display API v2 + ручной CSV/ZIP импорт из TikTok Studio. | Неопубликованное/непрошедшее аудит приложение TikTok не позволяет прямой public-постинг (только Inbox). Display API v2 **не отдаёт** досмотры (`full_watch_rate`), время просмотра и сохранения (`Saves: N/A`). В `v6.7.3` слот Inbox переведён на `manual_required` + кнопка `✅ Опубліковано` — **не проверено в production**. | `[частично реализовано]` (загрузка в Inbox проверена; новая кнопка `✅ Опубліковано` не проверена) |
| **YouTube** | `manual` | `public` / `unlisted` / `private` / `manual` | Автозагрузка Shorts (`T3–T5`) через YouTube Data API v3 (`core/youtube_pub.py`), обрезка заголовка `<=100` (`clampYtTitle`), сборка YouTube Analytics API v2 с разделением Shorts и `L1` (16:9). `T1.1/T1.2` — ручные. | YouTube API запрещает автоматический выбор обложки для Shorts и имеет строгие квоты загрузки (10 000 units/day; 1 upload = 1 600 units). В `manual` режиме работает только напоминалка + ручное закрытие. | `[реализовано и проверено в production]` (аналитика и напоминалки); `[частично реализовано]` (автозагрузка выключена режимом `manual`) |
| **X (Twitter)** | `manual` | `manual` (в коде есть `x_publish_mode`, но автопостинг не реализован) | В `v6.7.4`: 7/7 чистый текст `x/text` в `19:40` с автоподготовкой текста за 15 мин + ручное напоминание. `worker/src/x.js` умеет только синк аналитики. | **X закрыл бесплатный тариф API в феврале 2026** (теперь pay-per-use: ~$0.015/пост без ссылки). Автопостинг сознательно не подключается ради требования `$0`. Автогенерация текста перед напоминанием (`v6.7.4`) — **не проверена в production**. | `[частично реализовано]` (только ручной поток; авто-черновик `v6.7.4` не проверен) |

---

## 9. ИИ-помощники: полномочия, алгоритмы, промпты, память и влияние

### 9.1. Стек моделей (`$0` Free Tier)
- **Worker (`calendar.js`, `signals.js`, `competitors.js`, `pitch.js`):** каскад `gemini-flash-latest` → `gemini-3.5-flash-lite` → `gemini-3.8-flash`.
- **Python Core (`brain.py`, `critic.py`, `strategist.py`):** каскад `gemini-4-hydrogen` → `gemini-3.8-flash` → `gemini-flash-latest` → `gemini-3.5-flash-lite` с быстрым failover на 429/503 через заголовок `x-goog-api-key`.
- **Озвучка:** Gemini 3.8 TTS (7 голосов, одиночная и диалоговая генерация).
- **Изображения:** Cloudflare Workers AI FLUX.

### 9.2. Роли ИИ-агентов и их реальные полномочия
1. **Сценарист / Режиссёр (`core/brain.py`, `worker/src/pitch.js`):**
   - *Источники:* Brand Passport (D1), `Language Rules`, директивы Совета ИИ (`council_directives`, до 5 шт.), 14-дневные хуки, список SFX.
   - *Влияние:* генерирует питчи, сценарии `T1–T5`, раскадровку, промпты FLUX и SFX-метки. Не может публиковать без `Approve` владельца.
2. **Редакционный Критик (`core/critic.py`):**
   - *Роли:* 3 ревьюера (редактура/хук, ритм/монтаж, язык/субтитры) + программный аудит `.ass` (потолок оценки `<= 5.0` при дефектах субтитров).
   - *Полномочия:* может выполнять авто-полировку текста (`_merge_refined_editorial_fields`), логировать блокеры в `interruptions`, выводить разбор в Telegram (`🏛 Разбор ИИ`).
3. **5-агентный Совет ИИ (`core/strategist.py` — `weekly_strategy`, `breakout_council`, `agent_report`):**
   - *Запуск:* автоматически Пн/Чт в `04:40 UTC` или вручную `/strategy` / `/council`.
   - *Источники:* `/api/strategy/context` (до 60 видео из `analytics_videos`, `audience_profile`, `competitor_outliers`, `breakouts`, `previous_strategy`, 30 последних `jobs` со `script_json`).
   - *Выход:* сохраняет `weekly_strategy:<brand>` в D1 `settings` и перезаписывает `06-ANALYTICS/LIVE_Council.md`. Поле `next_week_directives` автоматически подмешивается в промпты сценариста (`GET /api/brands/:slug`).
   - *Жёсткие ограничители (`v6.5.7`, `v6.7.2`):* запрещено переводить `T1.1/T1.2` в видео, запрещено банить флагман `T5`, уточнены лимиты TikTok API по retention и разделена диагностика Shorts vs `L1`.
4. **Автогенератор слотов (`worker/src/calendar.js` → `generateSlotContent`):**
   - *Запуск:* за 15 мин до выхода в `runCalendarReminders` (для пустых `threads/text`, `telegram/post`, `x/text`) или вручную кнопкой `cal_gen`.
   - *Память и антидубли:* 18 последних заголовков площадки из `analytics_videos` + 14 слотов из `calendar_slots` + `getRecentAllTopics()`; для Threads — опора на вчерашний (`11:30`) или сегодняшний (`20:30`) пост Instagram (`igAnchorRef`); для всех — `getLiveIntelligenceContext()` (актуальный Playbook + тренды).
   - *Промпты (`v6.7.4`):* для Threads и X зашит жёсткий лимит 80–240 символов, разговорное «ти», запрет хэштегов и коучинговых терминов; для Telegram оставлен редакционный HTML-формат 550–850 символов с `<blockquote>`.
5. **Trend Scout & Weekly Playbook (`calendar.js`):**
   - `runMorningTrendScout()` — каждое утро (таймаут 12 с), локализован под `ui_lang` (`v6.7.1`).
   - `runWeeklyPlaybookUpdate()` и `runWeeklyAdaptiveTiming()` — по понедельникам в `05:00 UTC`. Playbook пишется в `settings` и влияет на генерацию постов; Adaptive Timing пересчитывает оптимальные часы на основе `analytics_videos` (применяется вручную кнопкой `cal_autotime`).
6. **Signals & Eternal Topic Ledger (`worker/src/signals.js`):**
   - Ведёт вечный список отработанных тем (`jobs` + `analytics_videos`), не давая повторять проходные темы, но разрешая сиквелы для вирусных хитов.

---

## 10. Известные ошибки, технический долг, костыли и опасные участки кода

1. **Монолитные god-files (`[частично реализовано]` — техдолг высокого риска):**
   - `worker/src/calendar.js` — **200.8 КБ** (~3 600+ строк): шаблон, миграции, планировщик, автогенерация, 6 площадок, UI-карточки и все callback-и в одном файле. Крайне высок риск регрессий при правках.
   - `core/pipeline.py` (80 КБ), `core/brain.py` (70 КБ), `worker/src/analytics.js` (62 КБ), `worker/src/index.js` (60 КБ), `core/strategist.py` (59 КБ), `worker/src/vault.js` (55 КБ).
2. **Публичный репозиторий с «грязной» историей Git (`[не работает]` — риск безопасности):**
   - Репозиторий `Public`, ветка `main` не защищена (`protected: false`), `Dependabot alerts` и `Secret scanning` выключены.
   - В старой истории коммитов (например, коммит `08e3668` от 2026-12-19 и старые ручные коммиты) навсегда сохранились удалённые файлы первого бренда и личная почта коммиттера.
3. **Единый `WORKER_API_SECRET` для всех 24+ внутренних роутов (`[частично реализовано]`):** нет разделения прав между чтением, записью и публикацией.
4. **Костыль в `core/__init__.py`:** перехват `sys.argv` при импорте пакета ради `sync_repo_mirror` вместо штатного `--mode` в `core/pipeline.py`.
5. **Сырые `ALTER TABLE` в `deploy-worker.yml`:** 17 последовательных команд вместо `wrangler d1 migrations`.
6. **Синхронные тяжёлые callback-и в Telegram webhook (`worker/src/calendar.js`, `competitors.js`, `analytics.js`):** операции `cal_derive`, `cal_gen`, `comp_social_scan`, `council_playbook:refresh` выполняются без `ctx.waitUntil()`. При задержке Gemini/Tavily >15–20 с Telegram повторяет доставку webhook (частично смягчено `webhook_dedup`, но пользователь получает подвисание).
7. **Непагинированный клиент бекапа `/api/backup/export`:** эндпоинт отдаёт максимум 2 000 строк на таблицу за вызов, и при ошибке отдельной таблицы возвращает общий `ok: true` (ошибка спрятана внутри `tables[tbl] = { error }`).
8. **Глобальные ключи настроек и однобрендовые кроны:** `active_brand`, режимы публикаций (`ig_publish_mode`, `tg_publish_mode`, `threads_publish_mode`, `tiktok_publish_mode`, `youtube_privacy`) и утренние кроны (`30 4`, `40 4`, `0 5`) глобальные на один бренд — блокирует `Channel 02+` (Stage 5).
9. **Мёртвый/устаревший код и дубли:**
   - `worker/src/queue.js` (18.5 КБ) — почти полностью вытеснен `calendar.js`.
   - `worker/src/vault.js` → `runScheduledPublications()` всё ещё вызывается каждые 5 минут в `index.js`, хотя планировщиком объявлен `calendar.js`.
   - Дубли секретов `TG_CHANNEL_ID` / `TELEGRAM_CHANNEL_ID` и `YT_REFRESH_TOKEN` / `YOUTUBE_REFRESH_TOKEN`.
10. **Неполная защита в мелких местах:**
    - `worker/src/threads.js` → `signThreadsState()` не падает fail-closed при пустых секретах.
    - `core/http_retry.py` используется не во всех внешних HTTP-вызовах (`critic.py`, часть `analytics.py`).
    - `/health` возвращает статический JSON без реального `SELECT 1` к D1.
    - Устаревание Node.js 20 в GitHub Actions (`actions/checkout@v4`, `setup-python@v5`, `setup-node@v4` выдают warning о принудительном запуске на Node 24).
    - Хардкод русского текста в алерте сбоя в `.github/workflows/stage1-vertical-slice.yml` (`⚠️ Ошибка рендера...`).
11. **Регулярные HTTP 429 / 503 на Gemini Free Tier:** исторически встречались в ~85% запусков `render` и `weekly_strategy`; система выживает за счёт каскада моделей, но при пиковых нагрузках `weekly_strategy` может падать на более слабую модель (`gemini-3.5-flash-lite`) с просадкой качества анализа.

---

## 11. История последних 20 существенных изменений

| # | Версия / SHA | Дата (UTC) | Суть и причина изменения | Тестирование | Регрессии / статус проверки |
| --- | --- | --- | --- | --- | --- |
| 1 | **`v6.7.4`** `00d7bd5` | 2026-12-28 | Calendar 2.3 (`TEMPLATE_VERSION=10`): починка схлопывания `threads/text` (`11:30`+`20:30`), TG 7/7 + YT `L1` ссылки, X 7/7 текст + авто-черновик, удаление пустых Stories 19:45, «человеческий» тон Threads/X и связка с IG. | 17 Py + 28 JS pass (`#21`). | `[реализовано, но не проверено]` в production (первая волна 29.12). |
| 2 | **`v6.7.3`** `bcfe2e9` | 2026-12-28 | TikTok Inbox → `manual_required` + кнопка `✅ Опубліковано`; IG Reels `is_ai_generated` (с откатом) + `cover_url`/`thumb_offset`; перевод 3 строк в `publish.py`; условный 1-й коммент в чек-листе YT; единое «ти» в `x/text`. | 17 Py + 27 JS pass (`#20`). | `[реализовано, но не проверено]` в production. |
| 3 | **`v6.7.2`** `db9b820` | 2026-12-28 | Убран хардкод русского из `runWeeklyPlaybookUpdate`; добавлен 14-дневный антидубль открытий для автотекстов; фильтр `media_missing`/`broken_link` и внешних квитанций в `cal_pick_vid`; уточнения для Совета ИИ по TikTok API и T1 vs T2. | 17 Py + 26 JS pass. | Вечерняя волна 28.12 прошла 5/5; долгосрочный антидубль и Playbook `[реализовано, но не проверено]`. |
| 4 | **`v6.7.1`** `93da0ec` | 2026-12-28 | Починен счётчик публикаций за 24ч в утреннем брифинге (`calendar_slots` вместо `jobs.created_at`, показывавшего `0` для Vault); локализован `runMorningTrendScout` под `ui_lang`. | Unit + mock test pass. | `[реализовано, но не проверено]` на следующем утреннем брифинге. |
| 5 | **`v6.7.0`** `fba3ac7` | 2026-12-27 | Передача `slot_id` во все Stage 2 диспатчи; ручной запуск TT/YT и ретрай `dispatched` из карточки; non-fatal fallback при 400 у `YT_REFRESH_TOKEN`; сохранение `target_tier`; `clampYtTitle(<=100)`; локализация 35+ чек-листов; отделение YouTube `L1` (16:9). | Unit + CI pass. | `[частично реализовано]` (проверена база; `L1` и все ручные кнопки требуют допроверки). |
| 6 | **hotfix** `563e353` | 2026-12-27 | Прямой коммит `fix(publish)`: убит 5-минутный цикл ретраев TikTok, принято `PROCESSING_UPLOAD` с `publish_id`, live-дедупликация по `analytics_videos`, пропуск >60s IG Stories без Fatal, логирование Meta subcodes. | Проверено в бою 28.12. | `[реализовано и проверено в production]`. |
| 7 | **`v6.6.6`** `3aa11bd` | 2026-12-26 | Полная локализация оставшихся callback-экранов `calendar.js` (`cal_repack`, `cal_autotime`, `cal_tierstats`, `cal_spread`). | CI pass. | `[реализовано и проверено в production]`. |
| 8 | **`v6.6.5`** `1ce6751` | 2026-12-26 | Включение X в лимит 1 пост/день (`isMainFeedSlot`), явный `autoFailReason` при отсутствии 4:5 URL для IG. | CI pass. | `[реализовано и проверено в production]`. |
| 9 | **`v6.6.4`** `495c05f` | 2026-12-25 | Завершение 100% английского кода Worker (18/18 модулей `worker/src/*.js` без кириллицы, локализация `calendar.js`). | CI zero-Cyrillic pass. | `[реализовано и проверено в production]`. |
| 10 | **`v6.6.3`** `ce27134` | 2026-12-25 | Локализация `analytics.js` (17/18 модулей), переход на Unicode `\p{L}\p{N}` regex. | CI pass. | `[реализовано и проверено в production]`. |
| 11 | **`v6.6.2`** `f7e2ba9` | 2026-12-25 | Локализация `vault.js` (16/18 модулей). | CI pass (после серии правок якорей на staging). | `[реализовано и проверено в production]`. |
| 12 | **`v6.6.1`** `519d68f` | 2026-12-25 | Локализация `pitch.js`, `competitors.js`, `index.js` (15/18), динамический `{repLang}`, фикс `parse_mode: HTML` в крон-алертах. | CI pass. | `[реализовано и проверено в production]`. |
| 13 | **`v6.6.0`** `669c6b8` | 2026-12-25 | Разделение локалей Worker на `locales/{en,uk,ru,index}.js`, очистка 10 базовых модулей Worker от кириллицы. | CI pass. | `[реализовано и проверено в production]`. |
| 14 | **`v6.5.9`** `ab625bc` | 2026-12-25 | 100% английский `core/*.py` + `core/i18n.py` + `core/locales/{en,uk,ru}.json`. | CI pass. | **Регрессия:** 3 строки в `publish.py` остались английскими (исправлено в `v6.7.3`). |
| 15 | **`v6.5.8`** `199dfa5` | 2026-12-25 | Вынос правил языка бренда в Drive `01-BRAND/Language Rules`, удаление утечек бренда/каста из `main`, перевод Gemini `?key=` на `x-goog-api-key`. | CI pass. | `[реализовано и проверено в production]` (история Git остаётся публичной). |
| 16 | **`v6.5.7`** `e620716` | 2026-12-25 | Жёсткая фиксация `T1.1/T1.2` как статичных PNG и защита `T5` в AI Council; YT Shorts 1-second hook gate и `_sanitize_youtube_title`. | CI pass. | `[реализовано и проверено в production]`. |
| 17 | **`v6.5.6`** `ae7d56d` | 2026-12-25 | Ограничение парсера `cast` заголовками, удаление `preview_thumb_b64` из D1/бекапов, `_fix_mojibake` в `LIVE_Analytics.md`, фикс мёртвой проверки `igCfg.expires_at` и счётчика ошибок Tavily. | CI + живой `sync_brands` + `d1_backup`. | `[реализовано и проверено в production]`. |
| 18 | **`v6.5.5`** `c9bd247` | 2026-12-25 | Апгрейд Audio Director (каталог до 120 SFX, `beat_durs`, `loudnorm`, `riser`), двойные видео (Master + `[NoMusic].mp4`), `_PUBLISHED/`, удаление `04-MUSIC/t5/`. | CI pass. | `[частично реализовано]` (не все ветки `_PUBLISHED` проверены на длинном цикле). |
| 19 | **`v6.5.4`** `a28fdf9` | 2026-12-24 | Авто-диспатч TikTok Inbox и YouTube Shorts из `runCalendarReminders`, теги формата+тира. | CI pass. | **Регрессия:** вызвала 5-мин цикл повторов TikTok (устранено в `563e353`). |
| 20 | **`v6.5.0–v6.5.3`** `574b01f`..`d0bee53` (+ `83457e5`) | 2026-12-23..24 | Закрытие P0/P1 аудита: честный `dispatched → published`, `webhook_dedup`, блок stale-`approve`, `retry_ig`, фикс `tg_channel_help`, `interruptions`, `[observability]`, порядок кронов `04:30→04:40`, `drive_cleanup.py`, обновление 4 workflows. | CI + боевые кроны + `dry_run`. | `[реализовано и проверено в production]` (кроме полного боевого цикла `03-SOURCES/` cleanup). |

---

## 12. Открытые задачи, планы, идеи, отклонённые решения и обоснование архитектуры

### 12.1. Открытые задачи (приоритетный бэклог)
1. **48-часовая боевая верификация `v6.7.3` и `v6.7.4` `[не начато]`:**
   - Проверить миграцию `TEMPLATE_VERSION = 10` в D1 (наличие `11:30` и `20:30` в Threads, ежедневный TG, чистый текст X, отсутствие пустых Stories).
   - Проверить качество «человеческих» текстов Threads/X и привязку к IG.
   - Проверить на реальном вечернем выходе: кнопку `✅ Опубліковано` для TikTok Inbox, пометку `is_ai_generated` и обложку (`thumb_offset`/`cover_url`) в IG Reels, авто-анонс YouTube `L1` в Telegram.
2. **Обновить устаревшую документацию в репо:** `PROJECT.md`, `ROADMAP.md`, `README.md`, `STATE.md` (шапка), `core/README.md`.
3. **Рефакторинг `worker/src/calendar.js` (200 КБ):** разбить на модули (`calendar_template.js`, `calendar_sync.js`, `calendar_publish.js`, `calendar_gen.js`, `calendar_ui.js`).
4. **Зачистка техдолга CI/D1:** перевести 17 `ALTER TABLE` на `wrangler d1 migrations`, убрать костыль `core/__init__.py` в `--mode sync_repo_mirror`, перевести тяжёлые callback-и на `ctx.waitUntil()`, убрать дубли секретов (`TELEGRAM_CHANNEL_ID`, `YOUTUBE_REFRESH_TOKEN`), добавить пагинацию на клиентской стороне `d1_backup` и скрипт восстановления D1.
5. **Аналитика v2 (`[только запланировано]`):** раздельные KPI для видео (`T3–T5`) vs статики/каруселей (`T1–T2`), классификация типов хуков по медиане удержания.
6. **Stage 5 (`v7.0`, `[только запланировано]`):**
   - Мультибрендовость (`Channel 02+`): изоляция токенов соцсетей, настроек режимов, часовых поясов, TG-канала и перевод утренних кронов на цикл по всем активным брендам.
   - Сборщик длинных форматов: Deep Vertical (90–150 с) и горизонтальный YouTube 16:9 (6–8 мин) с главами.

### 12.2. Отклонённые решения и причины ключевых архитектурных выборов
- **Автопостинг в X (Twitter) — отклонён:** с февраля 2026 X убрал бесплатный тариф API (теперь pay-per-use ~$0.015/пост). Отклонён ради строгого соблюдения принципа `$0`.
- **Перевод репозитория в Private — отложен владельцем:** при переводе в Private на GitHub Free включается лимит 2 000 минут Actions/мес (на Public безлимит). Владелец осознанно оставил репозиторий Public, приняв правило «никаких секретов и данных бренда в коде».
- **Отдельные ручные `T0` Stories (19:45) — удалены в `v6.7.4`:** на старте канала Stories видят только текущие подписчики, ручное оформление 6 раз в неделю давало околонулевой ROI при высокой рутине; достаточно 5-секундного репоста Reels/карусели.
- **T1 как 9-секундное видео — отклонено:** T1.1/T1.2 закреплены строго как статичные PNG (`9:16` + `4:5`) для скорости рендера и чистоты матрицы форматов.
- **Папка `04-MUSIC/t5/` — удалена (`v6.5.5`):** избыточное дробление аудиотеки.
- **Релизы через `.zip` в Drive (`apply-drive-update.yml`) — оставлены как основной/резервный механизм:** исторически созданы для обновления в один тап с телефона (`/update_os`) и обхода ограничений редактирования крупных файлов через облачный MCP-шлюз.

---

## 13. Лимиты, квоты, расходы и ограничения бесплатных тарифов

| Сервис | Тариф / Расход | Ограничения Free Tier | Фактический статус в проекте |
| --- | --- | --- | --- |
| **Cloudflare Workers** | Free (`$0`) | 100 000 req/day, 10 ms CPU (paid/free limits), **50 subrequests/вызов**, **макс. 5 cron-триггеров**, 128 МБ RAM. | Используется **4 из 5** cron-слотов. Утренние задачи разнесены по 3 фазам, чтобы не упираться в 50 subrequests. |
| **Cloudflare D1** | Free (`$0`) | 5 ГБ хранилища, 5 млн чтений/день, 100 тыс. записей/день. | Текущий объём < 2 МБ (после вырезки `preview_thumb_b64`). Запас огромный. |
| **Cloudflare Workers AI (FLUX)** | Free (`$0`) | 10 000 Neurons/day. | Хватает на ежедневные карточки/карусели и 1–2 видео `T3`. |
| **GitHub Actions** | Free Public (`$0`) | **Безлимитные минуты** на Public-репо. (При переходе в Private — **2 000 мин/мес**). | ~786 прогонов за проект; при активной отладке 2 000 мин/мес можно быстро сжечь. |
| **Google Gemini API (AI Studio)** | Free (`$0`) | Жёсткие RPM/RPD-лимиты (частые 429/503 на старших моделях). | **Главное узкое горлышко.** 28 из 32 рендеров и 10 из 12 `weekly_strategy` ранее ловили 429; система держится на 4-уровневом каскаде failover. |
| **Tavily Search API** | Free (`$0`) | **1 000 запросов/мес.** | Счётчик ведётся в D1 (`tavily_usage_YYYY-MM`), алерт на 85%. |
| **YouTube Data API v3** | Free (`$0`) | **10 000 units/day** (1 upload = 1 600 units, search = 100 units). | Хватает с запасом для 1 канала; при сканировании конкурентов нужно беречь квоту. |
| **TikTok API** | Free (`$0`) | Display API v2 не отдаёт retention/saves; без аудита приложения — только Inbox Drafts. | Работает в режиме Inbox + ручной импорт CSV из TikTok Studio. |
| **Instagram / Threads Graph API** | Free (`$0`) | Stories API: видео `<= 60s`; требуется публичный HTTPS URL медиа на момент скачивания краулером Meta; токены требуют продления. | Временный авто-отзываемый Drive-мост для Reels; для `T1`/`T2` PNG ссылки отзываются при бекапе после архивации. |
| **X API v2** | **НЕ Free** (pay-per-use) | ~$0.015/пост без ссылки, ~$0.20 со ссылкой, ~$0.001/read. | **Отключён для автопостинга** ради `$0`. |
| **Google Drive** | Личный аккаунт | Лимит диска аккаунта. | Отображается в `/limits` как справочная оценка, а не факт API. |

---

## 14. Проблемы владельца, которые до сих пор не решены или не подтверждены

Честный перечень болей владельца, на которые новому техническому руководителю нужно обратить внимание в первую очередь:

1. **Неподтверждённая стабильность календаря после `v6.7.4` (`[реализовано, но не проверено]`):**
   - Исчезновение вечернего Threads (`20:30`), пустой Telegram 4 дня в неделю и навязчивые пустые Stories (`19:45`) исправлены в коде `v6.7.4`, но **ещё не прошли ни одного живого дня в production**.
2. **Общее неудобство и хрупкость UX календаря (`[частично реализовано]`):**
   - Календарь управляется через инлайн-кнопки в Telegram при 200-килобайтном `calendar.js`. Нет наглядного визуального обзора всей недели в одном окне (кроме текстовых сводок), а при перераскладке (`repack`) слоты с совпадением `(job_id, platform)` или с уже опубликованным `job` могут молча исчезать/пропускаться.
3. **Задержки и ошибки удаления/очистки слотов и задач (`[частично реализовано]`):**
   - Связка статусов `jobs.status` ↔ `calendar_slots.status` исторически давала «невидимые» задачи (удаление слота без возврата задачи в `vaulted`, либо `jobs.status='published'` при наличии будущих `ready`-слотов). Несмотря на точечные патчи, единой строгой state-machine с транзакционными инвариантами между `jobs` и `calendar_slots` до сих пор нет.
4. **Риски дублирования и неполной проверки публикаций (`[частично реализовано]`):**
   - Антидубль по `analytics_videos` и 14-дневным открытиям добавлен (`563e353`, `v6.7.2`), но при рассинхроне синхронизации аналитики (например, если видео вышло вечером, а синк аналитики был утром) дубль теоретически всё ещё возможен.
   - Новые механизмы `v6.7.3` (кнопка `✅ Опубліковано` для TikTok Inbox, авто-метка `is_ai_generated` и `cover_url`/`thumb_offset` в IG Reels) **не проверены на реальной публикации** — особенно поведение Meta API на параметре `is_ai_generated`.
5. **Качество работы ИИ-помощников (`[частично реализовано]`):**
   - Владелец жаловался на «коучинговый» тон, воду и умные фразочки в постах. Промпты Threads и X переписаны в `v6.7.4`, но **живые генерации по новым промптам ещё не оценивались глазами владельца**.
   - Совет ИИ (`core/strategist.py`) регулярно упирается в 429/503 на Gemini Free Tier и работает на неполных данных по TikTok (нет retention/saves без ручного CSV).
   - Раздельные KPI (видео vs статика/карусели) и классификация хуков так и **не реализованы** (`[только запланировано]`).
6. **Пустые слоты YouTube Shorts и X в живой сетке (на срез 2026-12-28):**
   - В живой D1 на 29.12–03.01 бэклог идей был очищен (`idea: 0`), слоты TikTok и Instagram заполнены на 6/6 дней, а YouTube Shorts — пуст на 5 из 6 дней (контент нужно донакидать/разложить вручную).
7. **Усталость владельца от ложных алертов и хаотичного процесса релизов:**
   - В ходе отладки через `stage1-vertical-slice.yml` падения вспомогательных скриптов слали владельцу в Telegram пугающие сообщения `⚠️ Ошибка рендера`. Новым агентам **категорически не рекомендуется** гонять отладочные скрипты через боевой workflow с Telegram-алертами.

---

## 15. Что известно только из переписки и не зафиксировано в репозитории

1. **Запрос владельца на смену режима работы:** владелец устал от непрерывных микропатчей и «вечного ремонта»; стратегический приоритет после проверки `v6.7.4` — **заморозка лишних доработок кода** и переход к спокойному производству контента и наблюдению за цифрами.
2. **Вкусовые критерии «человеческого» контента:** владелец явно отверг афористично-коучинговую подачу; эталон — 2–3 короткие строки на «ти», будто написанные с телефона за 15 секунд (утро — бытовое наблюдение от вчерашнего IG, вечер — неудобная дилемма/провокативный вопрос от сегодняшнего IG).
3. **Позиция по Telegram:** «в ТГ должно быть всё» — допустимы 2–3 поста в день (ежедневный текст + кросспост всех роликов, каруселей, карточек + ссылки на широкие YouTube-видео `L1`).
4. **Позиция по X:** только чистый короткий текст (как в Threads), без платного X API.
5. **Позиция по публичности репозитория:** владелец знает о публичности `serialexcel6/media-loop-os` и осознанно оставил его Public ради безлимитных минут GitHub Actions, при условии строгого запрета на секреты и данные бренда в новых коммитах.
6. **Текущее состояние данных в D1 (по срезу 2026-12-28):**
   - Вручную/скриптами заархивированы 4 старые мёртвые задачи от 18.12 и 12 старых идей (`idea: 0`), закрыты старые записи в `interruptions` (`0` открытых).
   - Активные режимы в D1 на 2026-12-28: `tg_publish_mode = auto`, `threads_publish_mode = auto`, `ig_publish_mode = auto`, `tiktok_publish_mode = inbox`, `youtube_privacy = manual`.
   - Вечерняя волна 2026-12-28 (ещё на `v6.7.2`) прошла 5/5 без сбоев.
7. **Техническая особенность среды предыдущего агента (почему были `repo-mirror` и `_build_*.py`):** у GitHub MCP-шлюза предыдущего агента метод `get_file_contents` возвращал только SHA без тела файла (отбрасывались `EmbeddedResource`), поэтому для чтения кода было создано зеркало `_SYSTEM/repo-mirror/`, а для сборки патчей использовались временные staging-ветки. Новому агенту с полноценным локальным клоном Git это обходить костылями не нужно.

---

## 16. Автоматические задачи, процессы и агенты, способные изменять код или состояние системы

### 16.1. Автономные процессы, изменяющие состояние системы (D1 / соцсети / Drive)
Все они **продолжают работать в штатном режиме** (не останавливались при передаче):

| Процесс | Расписание / Триггер | Что изменяет самостоятельно |
| --- | --- | --- |
| **Worker Cron `*/5 * * * *`** | Каждые 5 минут | Автогенерирует тексты для пустых `threads/text`, `telegram/post`, `x/text` за 15 мин до выхода; публикует в Telegram и Threads; диспатчит `stage2-publish.yml` для TG Video, IG Reels, TikTok Inbox (при `auto`/`inbox`); шлёт ручные напоминания; обновляет статусы в `calendar_slots`; досылает утренний брифинг (07:00–14:00 Kyiv). |
| **Worker Cron `30 4 * * *`** | Ежедневно 04:30 UTC | Синхронизирует аналитику TG/IG/Threads/X в `analytics_videos` / `analytics_daily` / `settings`; диспатчит `stage1-vertical-slice.yml` (`mode=sync_analytics`), который обновляет YouTube/TikTok аналитику и перезаписывает `06-ANALYTICS/LIVE_Analytics.md` на Google Drive. |
| **Worker Cron `40 4 * * *`** | Ежедневно 04:40 UTC | Сканирует конкурентов TG/Threads в `competitor_outliers`; по **Пн/Чт** диспатчит `mode=weekly_strategy` (AI Council перезаписывает `weekly_strategy:<brand>` в D1 и `LIVE_Council.md` на Drive, влияя на будущие промпты); по **Вс** диспатчит `mode=d1_backup` (заливает бекап в `_SYSTEM/backups/`, отзывает `anyone/reader` у старых PNG и запускает `core/drive_cleanup.py`). |
| **Worker Cron `0 5 * * *`** | Ежедневно 05:00 UTC | По **Пн** запускает `runWeeklyAdaptiveTiming` и `runWeeklyPlaybookUpdate` (обновляет Playbook в D1); ежедневно пишет в `morning_pages`, шлёт утренний брифинг и проверяет `checkSystemHealthAlerts` (пишет в `interruptions`). |
| **GitHub Actions `stage2-publish.yml`** | По диспатчу из Worker или вручную | Выдаёт и отзывает временный public-доступ на видео в Drive (для IG), публикует на площадки, обновляет `jobs` и `calendar_slots` через Worker API. |

### 16.2. Процессы, способные изменять код репозитория
- **`apply-drive-update.yml`:** **единственный автоматический процесс, который коммитит и пушит в `main`** (от имени `MediaLoop OS Updater <updater@medialoop.local>`) и затем запускает `deploy-worker.yml`. Работает **только по `workflow_dispatch`** (кнопка `/update_os` в Telegram или ручной запуск в GitHub Actions) — сам по расписанию не запускается.
- **`ci-guards.yml`:** запускается на `push` в `main`, но является **строго read-only** (только тесты, код и production не меняет).
- **Другие внешние AI-агенты / GitHub Copilot Automations:** на момент передачи в репозитории не подключены (`[неизвестно]` на уровне внешнего аккаунта GitHub, но в самом репо автоматических агентских workflow нет). Предыдущий агент **приостановил** любые изменения кода, деплои и миграции до отдельного распоряжения владельца.
