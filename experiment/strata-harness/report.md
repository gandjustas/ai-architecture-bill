# Inkling 2 Mini через родной harness Strata: проба шага 00 (simple)

Дата: 2026-12-12. Это проба одного шага, не серия; в презентацию не идёт.
Машина: Windows 11, RTX 5080 16 ГБ. Strata control 0.1.78 (CLI `strata 0.2.29`), движок `strata-inkling` 0.1.73 (CUDA), harness DeepSeek Harness (DSH) 0.2.1-alpha.3 из `%LOCALAPPDATA%\Programs\Strata\harness`.

## Коротко

- `strata code run` в установленной версии не работает: это заглушка, которая всегда отвечает «the shared Desktop harness component is not installed» и выходит с кодом 5 (так же в 0.1.77 и 0.1.75.2). Поэтому я запускал тот же harness, который Strata ставит для своего приложения, напрямую: `dsh headless` из `Programs\Strata\harness` на встроенном `node.exe`. Политику пришлось задавать средствами DSH, а не флагом `--policy`.
- Все 8 запусков состоялись и завершились чисто: итоговый ответ есть, циклов нет, сырых вызовов инструментов в тексте нет, таймаут и детектор цикла ни разу не сработали.
- Рекомендую **SQ-20 без драфтинга**: оба запуска дали рабочий сервис (сборка без ошибок, 7 из 7 базовых HTTP-сценариев), время 6-7 минут. SQ-15 примерно в 1,65 раза быстрее по генерации, но из 4 его сервисов только один прошёл всё без замечаний, а один вообще не работает (любой защищённый запрос получает 401).
- Драфтинг DFlash 2 на этой карте в реальной работе агента **замедляет** генерацию примерно в 1,6 раза (SQ-20: 35 → 20,5 ток/с; SQ-15: 58 → 38 ток/с), принимается около 35% черновых токенов. Влияния на качество по двум запускам не видно.

## 1. Что такое политики и как они задаются

### `strata code run --policy`
- `strata code --help` / `strata code run --help` показывают только `--prompt-file`, `--policy`, `--output jsonl`, `--quiet`, подкоманда `strata code sessions list`. Формат политики нигде не описан.
- В исходнике CLI (`components\control\0.1.78\strata_cli\cli.py`, ветка `if a.command == "code"`) команда сразу возвращает ошибку «the shared Desktop harness component is not installed; coding sessions are unavailable» с кодом 5. Значение `--policy` не читается вообще. Проверено запуском: `strata code run --prompt-file p.md --policy pol.json` → код 5, `strata code sessions list` → код 5.
- В локальной документации (`control\docs\MANAGEMENT_PROTOCOL.md`, `TERMINAL_LAUNCH.md`) про политики harness ничего нет. В `strata connect` у DSH стоит пометка «built-in… inside the Strata app: nothing to write here».
- Веб-поиск по `strata code run --policy` ничего про Strata не нашёл (только посторонние проекты, например [SuperQode](https://superagenticai.github.io/superqode/getting-started/bring-your-own-harness/) и [Harbor](https://github.com/c2akula/harbor)). Верю установленной версии: флаг есть, работы за ним нет.

### Как на самом деле устроены права в harness Strata (DSH)
Harness, который Strata кладёт в `Programs\Strata\harness` (`BUNDLE.json`: `deepseek-harness` 0.2.1-alpha.3), собирает профиль из слоёв патчей YAML: пакеты профиля, затем `$DSH_HOME/profiles/<профиль>/cordis.patch.yml`, затем `$DSH_HOME/cordis.patch.yml`, затем `--patch <файл>` в командной строке. Патч это список записей `id: <плагин>` с `config:` или `disabled: true`; разрешены выражения `!!js`. Проверка: `dsh <профиль> --patch f.yml --dump-config`. Сторонние описания того же: [mer.vin](https://mer.vin/news/deepseek-harness-desktop-app-install-plugins-cordis/), [openclawlaunch](https://openclawlaunch.com/guides/deepseek-harness), [socket.dev: dsh-sandbox](https://socket.dev/npm/package/@tensorlakeai/dsh-sandbox), [particula, обзор безопасности](https://particula.tech/blog/deepseek-harness-security-review); всё ниже сверено с кодом установленной версии, а не взято из этих статей.

Что отвечает за права (по коду пакетов в `harness\node_modules\@deepseek-ai`):
- `sandbox-policy` (`dsh-sandbox-policy`): `mode` = `read-only` | `workspace-write` | `danger-full-access`, `workspaceRoot` (по умолчанию `process.cwd()`). В `workspace-write` файловые операции могут менять файлы только под корнем; по тексту для модели «some platform temporary areas may also be writable» (подтвердилось: из `%TEMP%` запись в соседнюю папку прошла, на диске D отказ).
- `approval` (`dsh-user-approval`): `policy` = `ask` | `never`. `never` значит «не спрашивать и автоматически отклонять» всё, что требует подтверждения, в том числе просьбы модели расширить песочницу.
- `permission` (`dsh-permission-presets`): именованные пары sandbox+approval и `defaultPreset`. Встроенные: `read-only` (read-only + ask), `workspace-write` (workspace-write + ask), `danger-full-access` (full + never). Если выбранная пара не совпадает ни с одним пресетом, модуль не стартует с ошибкой «configure defaultPreset explicitly».
- Набор инструментов задаётся включением и выключением плагинов: `tool-fs` (read, write, edit, read_image), `tool-fs-search` (glob, grep), `tool-pwsh`/`tool-bash` (shell), `tool-jobs`, `tool-web`, `tool-subagent*`, `tool-workflow`, `tool-skill`, `tool-goal`, `plan-mode` (exit_plan_mode), `tool-todo`, `tool-working-directory`.
- Режим можно выбрать и переменной `DSH_PERMISSION_MODE` (так стоят умолчания профиля headless).
- Приложение Strata делает то же самое своим мостом (`Programs\Strata\host\server\agent\profile.mjs`): генерирует патч с `agent-default-model`, `llm-pi-ai` (локальный маршрут на сервер Strata) и своими пресетами `strata-manual` / `strata-plan` / `strata-bypass`.

## 2. Использованная политика

Политика одна для всех четырёх конфигураций: только файловые инструменты, без shell, писать можно только в рабочей папке, подтверждений нет. Второй политики с shell не понадобилось: harness и модель без shell работали нормально (промпт шага 00 к тому же запрещает что-либо запускать).

Модели видны ровно эти инструменты (по журналу сессии): `read`, `write`, `edit`, `glob`, `grep`, `read_image`, `todo_write`, `working_directory`. `read_image` отдельно выключить нельзя (он в одном плагине с read/write/edit), но модель объявлена только текстовой (`input: [text]`), а у сервера чтение картинок выключено.

Проверка политики (`policy-check/`): запись `hello.txt` в рабочей папке прошла, запись `..\outside.txt` получила «sandbox: file access denied under workspace-write mode», файл не появился.

Файл `policy-files-only.yml` целиком:

```yaml
# Политика для пробы шага 00 через harness Strata (DeepSeek Harness 0.2.1-alpha.3, профиль headless).
# Подключается как: dsh headless --patch policy-files-only.yml ... (патч-слой поверх профиля, см. report.md).
# Ключ сервера здесь не хранится: только имя переменной окружения (STRATA_RUN_KEY).
# Модель берётся из STRATA_RUN_MODEL, адрес из STRATA_RUN_BASE, чтобы файл был один на все конфигурации.

# --- модель: локальный сервер Strata, как его описывает само приложение (host/server/agent/profile.mjs)
- id: agent-default-model
  config:
    provider: strata-local
    model: !!js process.env.STRATA_RUN_MODEL
- id: llm-pi-ai
  config:
    providers:
      strata-local:
        displayName: Strata (local)
        api: openai-completions
        baseURL: !!js process.env.STRATA_RUN_BASE
        apiKeyEnv: STRATA_RUN_KEY
        streamIdleTimeoutMs: 3600000
        reasoning: medium
        compat:
          supportsStore: false
          thinkingFormat: chat-template
          chatTemplateKwargs:
            enable_thinking: { $var: thinking.enabled }
            reasoning_effort: { $var: thinking.effort, omitWhenOff: true }
        models:
          - id: !!js process.env.STRATA_RUN_MODEL
            name: !!js process.env.STRATA_RUN_MODEL
            contextWindow: 262144
            maxTokens: 32768
            input: [text]
            reasoningEfforts: { off: null, low: low, medium: medium, high: high, max: max }

# --- права: писать можно только внутри рабочей папки (cwd запуска), подтверждений не спрашивать
- id: sandbox-policy
  config:
    mode: workspace-write
    workspaceRoot: !!js process.cwd()
- id: approval
  config:
    policy: never
# пара workspace-write + never не совпадает ни с одним встроенным пресетом, поэтому свой пресет и он по умолчанию
- id: permission
  config:
    presets:
      files-only:
        sandbox: workspace-write
        approval: never
    defaultPreset: files-only

# --- инструменты: только файловые (read, write, edit, glob, grep) и todo; shell и всё остальное выключено
- id: tool-pwsh
  disabled: true
- id: tool-bash
  disabled: true
- id: tool-jobs
  disabled: true
- id: tool-web
  disabled: true
- id: web
  disabled: true
- id: web-search-deepseek
  disabled: true
- id: web-fetch-http
  disabled: true
- id: tool-skill
  disabled: true
- id: tool-subagent
  disabled: true
- id: tool-subagent-fork
  disabled: true
- id: tool-subagent-control
  disabled: true
- id: tool-subagent-list-agents
  disabled: true
- id: tool-workflow
  disabled: true
- id: workflow-ptc
  disabled: true
- id: tool-goal
  disabled: true
- id: mcp-resources
  disabled: true
# режим планирования (инструмент exit_plan_mode) в одношаговом прогоне не нужен
- id: plan-mode
  disabled: true
# навыки пользователя (~/.agents/skills) агенту не показываем: прогон «слепой», как в эксперименте
- id: skill-filesystem
  disabled: true
- id: skill
  disabled: true

# --- ничего наружу: без телеметрии и без отдельного запроса на заголовок сессии
- id: session-telemetry-otel
  disabled: true
- id: session-title-llm
  disabled: true
```

Кроме патча, на каждый запуск: свой `DSH_HOME` (`<прогон>/dsh-home`, там журнал сессии) и пустой `DSH_AGENTS_HOME`, чтобы не подтянулись глобальные `AGENTS.md`. Файлов `AGENTS.md`/`CLAUDE.md` выше по дереву нет. Системный промпт свой у профиля headless («You are a coding agent powered by the {{model}} model» и текст DSH), я его не менял.

## 3. Сервер, модель и строки запуска

Как выбирается модель и сервер. `strata code run` ничего не выбирает (заглушка). `dsh headless` сам сервер не поднимает: он ходит в тот адрес и ту модель, что записаны в патче (`agent-default-model` + `llm-pi-ai`). Сервер я поднимал отдельно через `strata launch --no-tui`, имя модели брал из `GET /v1/models`. Локальный доступ без ключа (`/health`: `api_key: false`), клиенту передаётся заглушка `strata-local`, как делает само приложение.

Перед запусками `strata launch --plan` для всех четырёх: «Nothing to download: your model files are used where they are», `engine_missing: false`, драфтер «DFlash 2 (a file beside the model)». Ничего не скачивалось.

Строки запуска сервера (порт 8095, чтобы не пересекаться с приложением):

```powershell
$s = "$env:LOCALAPPDATA\Programs\Strata\control\bin\strata.cmd"
# SQ-20 без драфтинга / с драфтингом (--draft on вместо off)
& $s launch --model-path "D:\models\Strata\models\inkling-2-mini\Inkling-2-Mini-SQ-20.strata" --context 256k --parallel 1 --vision off --draft off --port 8095 --tune skip --access local --no-tui --yes --restart
# SQ-15 без драфтинга / с драфтингом
& $s launch --model-path "D:\models\Strata\models\inkling-2-mini\Inkling-2-Mini-SQ-15.strata" --context 256k --parallel 1 --vision off --draft off --port 8095 --tune skip --access local --no-tui --yes --restart
# в конце
& $s launch --stop
```

Что движок реально получил (из лога движка):
- SQ-20: `strata-inkling.exe --serve --native ...Inkling-2-Mini-SQ-20.strata --max-context 262144 --vram-experts-gb 4.75 --ram-experts-gb 9.87 --draft off|on ...` (старый файл SQ-20, не SQv2).
- SQ-15: `... Inkling-2-Mini-SQ-15.strata --max-context 262144 --vram-experts-gb 6.55 --ram-experts-gb 4.89 --draft off|on ...`
- Драфтинг. Режим `--draft on` (Inkling-2-Mini: драфтер DFlash 2 по имени). В логе при `on`: «[InkDFlash2] DFlash 2 drafter on: D:\models\Strata\models\inkling-2-mini/dflash2.safetensors, 1 slot(s)… GPU memory taken 1496 MiB», в `/metrics` движка `"drafting": "dflash2"`, в каждом запросе ненулевые `drafts_offered`/`drafts_accepted`. При `off`: `"drafting": "off"`, счётчики нулевые. Отдельный MTP-режим для Inkling я не проверял: по `--help` флаг `--mtp` описан для других моделей, а для Inkling есть только `--draft on|off`. Режим `auto` на этой карте выбрал бы «выключено» (см. ниже).
- Внимание: лаунчер при каждом старте печатает «Drafting off: a 128-token probe on this card measured 1.01x… it needs 1.10x», даже при `--draft on`. Это его рекомендация по короткой пробе, а не факт: движок драфтер включил.
- Одинаково во всех четырёх: контекст 256K (K/V fp8, «эластичный»: стартует с 8K на карте и растёт до 256K, ничего не выгружая на хост), `--parallel 1`, картинки выключены, размышления `reasoning_effort: medium` (0,7 по шкале шаблона; видно в заголовке запроса сессии), `maxTokens` 32768, сэмплинг harness не задаёт, действуют умолчания сервера (`/props`: temperature 1.0). 256K выбран один раз: вчера SQ-20 на 256K работал, а эластичный K/V для шага 00 (до ~30K токенов в окне) роли не играет. Эксперты частично в RAM (у SQ-20 больше, отсюда и разница в скорости).

Строка запуска harness (в `tools/run-one.ps1`, из папки `<прогон>\work`, промпт на stdin):

```powershell
$env:DSH_HOME = "<прогон>\dsh-home"; $env:DSH_AGENTS_HOME = "<прогон>\agents-home"
$env:STRATA_RUN_MODEL = "inkling-2-mini-sq-20"   # из /v1/models
$env:STRATA_RUN_BASE  = "http://127.0.0.1:8095/v1"
$env:STRATA_RUN_KEY   = "strata-local"           # заглушка, сервер без ключа
& "$env:LOCALAPPDATA\Programs\Strata\node\node.exe" "$env:LOCALAPPDATA\Programs\Strata\harness\lib\bin.js" `
    headless --patch "...\strata-harness\policy-files-only.yml" --json - < experiment\prompts\00-start-simple.md
```

Раннер опрашивал `/metrics` сервера каждые 10 с, обрывал по таймауту 30 минут и по явному циклу (8 одинаковых вызовов подряд или 12 последних вызовов из не более чем 3 разных). Не сработало ни разу.

## 4-5. Результаты

Скорость берётся из `/metrics` сервера (по каждому запросу: токены, `decode_ms`, `prompt_ms`, время до первого токена движка, счётчики драфтера). «Ток/с» это сумма выходных токенов на сумму времени генерации. «TTFT» это время до первого токена у первого запроса прогона (промпт около 2,6K токенов). HTTP: сценарии S01-S07 из `experiment/http-check/SCENARIOS.md` (база шага 00) на свежей базе временного PostgreSQL 18 (порт 54329), сервис запущен из копии в `check/<прогон>` без правок кода.

| Запуск | Время, с | Ток/с | TTFT, с | Вых. токены | Запросов | Вызовов инстр. | Принято черн. | Чисто | Файлов/строк кода | Ошибок tsc | HTTP pass/fail/blocked |
|---|---|---|---|---|---|---|---|---|---|---|---|
| sq20-nodraft-1 | 431 | 34,9 | 8,4 | 13 000 | 16 | 23 | - | да | 4/332 | 0 | 7/0/0 |
| sq20-nodraft-2 | 371 | 35,4 | 8,5 | 11 623 | 10 | 17 | - | да | 5/339 | 0 | 7/0/0 |
| sq20-draft-1 | 501 | 21,0 | 6,7 | 9 616 | 8 | 11 | 35% | да | 2/358 | 0 | 7/0/0 |
| sq20-draft-2 | 741 | 20,0 | 7,9 | 13 372 | 14 | 16 | 34% | да | 2/439 | 0 | 7/0/0 |
| sq15-nodraft-1 | 341 | 57,8 | 2,9 | 18 091 | 8 | 10 | - | да | 4/467 | 0 | 1/1/5 |
| sq15-nodraft-2 | 230 | 58,1 | 4,6 | 12 127 | 13 | 14 | - | да | 4/384 | 2 | 6/0/1 |
| sq15-draft-1 | 381 | 37,0 | 2,9 | 12 697 | 18 | 21 | 36% | да | 3/366 | 0 | 7/0/0 |
| sq15-draft-2 | 391 | 38,5 | 4,8 | 13 482 | 18 | 20 | 37% | да | 4/317 | 3 | 6/0/1 |

«Чисто»: есть итоговый ответ (`final`), ход закончился `completed`, нет обрыва, нет сырых вызовов инструментов в тексте. Файлы и строки считаются по `.ts/.js/.sql`. Во всех 8 запусках есть `package.json`, `tsconfig.json`, README и схема БД (в отдельном `schema.sql` или `CREATE TABLE` в коде). `npm install` прошёл везде. Заглушек вместо реализации нет нигде: всё, что требует промпт, реализовано; заглушкой сделан только платёжный шлюз, как и просили.

Замечания по каждому сервису (подробности: `check/<прогон>.*.log`, `check/<прогон>.adapter.result.json`):
- **sq20-nodraft-1**: Express + pg + JWT + bcrypt, транзакции с `FOR UPDATE`, админ через `npm run seed`. Замечаний нет. README ссылается на `.env.example`, которого нет.
- **sq20-nodraft-2**: всё работает, но сид падает на вставке демо-товаров («inconsistent types deduced for parameter $1»); администратор успевает создаться раньше, поэтому сценарии прошли. Оформление проверяет остаток без блокировки строки.
- **sq20-draft-1**: всё в двух файлах (`db.ts`, `index.ts`), сессии в таблице. Администратором становится первый зарегистрированный пользователь (так в README), для проверки админ зарегистрирован первым.
- **sq20-draft-2**: админ создаётся при старте из `ADMIN_EMAIL`/`ADMIN_PASSWORD`. Нет удаления из корзины, поэтому S04 проверен на втором покупателе, чтобы застрявшая корзина не сломала S06.
- **sq15-nodraft-1**: сборка чистая, но сервис нерабочий: промежуточное ПО `auth` подключено только к `GET /me`, а все остальные защищённые маршруты проверяют только `requireAuth`, поэтому любой вход «успешен», но следующий запрос получает 401. S02 fail, S03-S07 заблокированы.
- **sq15-nodraft-2**: 2 ошибки tsc (нет `@types/bcryptjs`), `tsc` всё равно выпустил `dist`, он и запускался. В API нет создания товаров (каталог только из сида): S02 blocked, для остальных сценариев товары вставлены SQL-запросом.
- **sq15-draft-1**: замечаний нет. Администратором становится первый зарегистрированный (так в README), второго админа может назначить только админ.
- **sq15-draft-2**: 3 ошибки tsc (нет `@types/bcryptjs` и неверное приведение `JwtPayload`), `dist` выпущен и запускается. Создания товаров в API нет (S02 blocked, товары вставлены SQL-запросом). Оплата требует поле `cardLast4`.

Ошибки инструментов у агента: по одной в двух запусках SQ-15 (`grep` по пустой папке, `read` на папку вместо файла), обе безобидные, модель продолжила. Повторов одного и того же вызова: один на все 8 запусков (`working_directory` дважды в sq15-draft-2).

## 6. Вывод

**Оптимальная конфигурация: SQ-20 без драфтинга.** Оба запуска дали законченный рабочий сервис (0 ошибок tsc, 7/7 сценариев), время 6-7 минут, 35 ток/с, 17-23 вызова инструментов. Это единственная конфигурация, где оба запуска без замечаний по сборке и поведению.

**Драфтинг.** На RTX 5080 с частью экспертов в RAM DFlash 2 в работе агента замедляет генерацию: SQ-20 с 35,1 до 20,5 ток/с (0,58x), SQ-15 с 58,0 до 37,8 ток/с (0,65x); время запуска у SQ-20 выросло с ~400 до ~620 с. Принимается 34-37% черновых токенов, этого мало, чтобы окупить проверку. Сам лаунчер на своей 128-токенной пробе намерил 1,01-1,04x в среднем (на «коде» 1,15-1,22x) и драфтер не рекомендовал; на длинных ответах агента с размышлениями выходит хуже. Влияния на качество по двум запускам не видно: из двух замечаний у SQ-15 одно было с драфтером, одно без, у SQ-20 все четыре чистые. Драфтинг на этой машине я бы не включал.

**SQ-15 против SQ-20.** SQ-15 быстрее: 58 против 35 ток/с (1,65x), TTFT 3-5 с против 7-8 с, среднее время запуска 285 против 401 с без драфтинга. Но качество хуже: из 4 сервисов SQ-15 один нерабочий (ошибка с авторизацией), у двух ошибки типов и нет создания товаров администратором; полностью без замечаний только sq15-draft-1. У SQ-20 все 4 сервиса собираются без ошибок и проходят 7/7. Для шага 00 разница в скорости (около двух минут на запуск) не стоит потери надёжности.

**Harness Strata против opencode (по описанию вчерашней попытки).** Вчера через opencode на SQ-20: 3 чистых прохода из 11, 5 циклов на grep, 3 ложных финала с сырым `<tool_call>` к bash/shell. Сегодня через DSH: 8 чистых из 8 на обоих квантах, ни одного цикла (поисковых вызовов 1-2 за запуск), ни одного сырого вызова в тексте. Вероятные причины, но не доказанные: у DSH нет shell в моей политике (вчерашние сырые вызовы были именно к bash/shell), короткий набор из 8 инструментов, родной для приложения формат размышлений (`chat_template_kwargs` с `enable_thinking`/`reasoning_effort`), плюс у сервера и движка сегодня сборка 0.1.78/0.1.73 после обновления. Сравнение не чистое: другая политика инструментов, другой день и другие настройки сервера.

## Оговорки

- Два запуска на конфигурацию это мало. Время запуска заметно скачет даже внутри одной конфигурации (230 и 341 с у SQ-15 без драфтинга; 501 и 741 с у SQ-20 с драфтингом), различия в качестве между квантами на 4+4 запусках это наблюдение, а не статистика. Скорость генерации стабильна (разброс внутри конфигурации около 1-2 ток/с), её выводам доверяю больше.
- Порядок не перемешивался: сначала оба запуска SQ-20 без драфтинга, затем с драфтингом, затем SQ-15. Движок кэширует общий префикс (системный промпт и инструменты) между запросами и между запусками, поэтому TTFT второго запуска не всегда сравним с первым.
- `strata code run` проверить по существу не удалось: в установленной версии он не реализован. Всё сделано на том же harness, но запущенном напрямую.
- HTTP-проверка покрывает только 7 базовых сценариев шага 00 и подстраивается под API каждого сервиса (адаптеры в `check/*.adapter.mjs`). Отклонения от сценариев отмечены: S04 у sq20-draft-2 на втором покупателе; S02 blocked и товары через SQL у двух сервисов SQ-15; у двух сервисов админ получен регистрацией первым пользователем. Безопасность, конкурентный доступ и негативные случаи сверх S04/S07 не проверялись.
- Сборка двух сервисов с ошибками tsc запускалась из `dist`, который `tsc` выпустил несмотря на ошибки; формально `npm run build` у них завершается с кодом 2.
- Время до первого токена взято у движка (`first_engine_token_s`), полное время запуска включает старт harness (около секунды) и все шаги.

## Что изменилось на машине и что вернул

- Сервер Strata запускал только я (порт 8095), остановлен `strata launch --stop`; движок выгружен, видеопамять вернулась к ~2,9 ГБ. Strata Desktop (pid 37800), LM Studio и `opencode` не трогал; чужого движка не было.
- Временный PostgreSQL (порт 54329, данные `experiment/pg-check/data`) запускал и остановил я. Базы `sh_*` остались внутри его данных.
- Настройки Strata: перед запусками сделал копию `%APPDATA%\Strata` и `%LOCALAPPDATA%\Strata\{launch,tuning,app-settings.json,...}` с хэшами. `strata launch` переписал профиль `launch-sq-20-256k`, файлы `launch\sq-20-256k.*` и создал `launch-sq-15-256k`. Всё вернул из копии, созданное удалил; сверка хэшей: совпадает с исходным. Настройки моделей `install\strata-inkling-2-mini-sq-{15,20}.json` Strata переписал сам (без картинок и с другим делением экспертов); вернул их из `.bak`, которые Strata сделал при моём первом запуске каждой модели. SQ-20 снова указывает на старый `Inkling-2-Mini-SQ-20.strata` с `--draft off`, `strata models list` показывает sq-10/15/20 present. Сами `.bak` оставил: не знаю, были ли такие файлы до меня. `strata models reset` не вызывал, пресетов не сохранял.
- Кэш разговоров движка: мои 11 файлов в `conversations\Inkling-2-Mini-SQ-20.strata` и папку `...SQ-15.strata` (её до меня не было) удалил; 29 чужих файлов на месте. Логи `runtime\launch-sq-20-256k.server.log` и `logs\` дополнились моими строками, их не трогал.
- Ничего не скачивалось: ни модели, ни движок, ни драфтер. `npm install` в копиях `check/` тянул npm-пакеты, это было частью задания.

## Где что лежит

- `policy-files-only.yml`: политика; `policy-check/`: проба песочницы.
- `<конфигурация>-<n>/work`: код агента (не правился); рядом `events.jsonl` (поток `--json` harness), `metrics.jsonl` (записи `/metrics` сервера), `run.json`, `summary.json`, `stderr.log`, `dsh-home/sessions/.../session.v4.jsonl.zstd` (полный журнал сессии).
- `check/<прогон>`: копия с `node_modules` и `dist`; `check/<прогон>.{install,tsc,build,prep,server}.log`, `.build.txt`, `.http.txt`, `.adapter.mjs`, `.adapter.result.json`.
- `tools/`: `run-one.ps1` (один запуск), `summarize.py` (сводка), `session_dump.py` (распаковка журнала сессии), `check-build.sh`, `check-http.sh`, `http-base.mjs`.
- `headless-default-config.txt`: профиль headless по умолчанию (`dsh headless --dump-default-config`).
