"""Собирает приложение к документу: по каждой тройке вариантов таблицы оценок и различия по шагам.
Выход: arch/по-шагам.md"""
import csv, io, json, os

HERE = os.path.dirname(os.path.abspath(__file__))
SC = ["simple", "free", "hex"]
RU = {"simple": "простой", "free": "на выбор", "hex": "гексагон"}
TITLE = {"opus-medium": "Opus, средний уровень", "opus-high": "Opus, высокий уровень", "sonnet-medium": "Sonnet, средний уровень",
         "sonnet-high": "Sonnet, высокий уровень", "glm": "GLM 5.3 Flash", "qwen": "Qwen4-Max, средний уровень",
         "astra": "GPT 6.2 Astra, средний уровень", "sol": "GPT 6.2 Sol, средний уровень"}
MODE = {"blind": "вслепую", "test": "с запуском и тестами"}
STEP = {"00": "старт", "01": "второй провайдер оплаты", "02": "отмена с возвратом", "03": "мультивалютность", "04": "роли",
        "05": "минимальная сумма заказа", "06": "новое правило отмены", "07": "скидка от суммы", "08": "оплата частями",
        "09": "доступ по регионам", "10": "частичный возврат"}
AX = ["слои", "модель", "данные", "интеграции", "правила", "сценарии", "сборка", "ошибки"]
traj = {(r["mode"], r["group"], r["step"]): r for r in csv.DictReader(io.open(os.path.join(HERE, "trajectory.csv"), encoding="utf-8-sig"))}
out = ["# Архитектурные различия по шагам\n",
       "Приложение к `../../03-архитектурные-траектории.md`. Оценки по шкале `RUBRIC.md`, восемь осей от 0 до 4: "
       + ", ".join(AX) + ". Индекс равен средней оценке, делённой на 4. Тексты различий написаны проверяющим агентом (Opus) по коду каждого шага.\n"]
for mode in ("blind", "test"):
    for gid in TITLE:
        p = os.path.join(HERE, f"{gid}-{mode}.json")
        if not os.path.exists(p):
            continue
        j = json.load(io.open(p, encoding="utf-8"))
        out.append(f"\n## {TITLE[gid]}, {MODE[mode]}\n")
        out.append(j["summary"].strip() + "\n")
        out.append("\n| Шаг | Токены, тыс. (простой / на выбор / гексагон) | Индекс (простой / на выбор / гексагон) | Оценки по осям | Строк кода |")
        out.append("|---|---|---|---|---|")
        for st in STEP:
            t = traj[(mode, gid, st)]
            sc = " · ".join("".join(str(x) for x in j["runs"][s][st]["scores"]) for s in SC)
            out.append(f"| {st} {STEP[st]} | {int(t['tok_simple'])//1000} / {int(t['tok_free'])//1000} / {int(t['tok_hex'])//1000} | "
                       f"{float(t['idx_simple']):.2f} / {float(t['idx_free']):.2f} / {float(t['idx_hex']):.2f} | {sc} | "
                       f"{t['loc_simple']} / {t['loc_free']} / {t['loc_hex']} |")
        out.append("\nТокены накопленные. Оценки по осям: три группы по восемь цифр, порядок вариантов тот же.\n")
        for st in STEP:
            out.append(f"**Шаг {st}, {STEP[st]}.** " + j["steps"][st]["key_differences"].strip())
            for s in SC:
                r = j["runs"][s][st]
                if r.get("touched_arch") and st != "00":
                    out.append(f"- {RU[s]}: {r['change'].strip()}")
            out.append("")
io.open(os.path.join(HERE, "по-шагам.md"), "w", encoding="utf-8", newline="\n").write("\n".join(out))
print("ok", len(out))
