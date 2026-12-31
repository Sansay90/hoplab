"""Пересчитать ожидания в общих примерах (calc-cases.json, program-cases.json, scale-cases.json, ferment-cases.json,
reminder-cases.json, format-cases.json)
и каталог видов оборудования (kinds.json) по реализации сервиса.

Запускать, только когда правило намеренно изменено в обеих реализациях: после пересчёта packages/core должен
сойтись с новыми ожиданиями сам (pnpm --filter @hoplab/core test), иначе реализации разошлись. Из папки hoplab/service:

    python ../shared/update.py
"""
import json
import os
import sys
from types import SimpleNamespace

SHARED = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(SHARED), "service"))

from pydantic import TypeAdapter  # noqa: E402

from app.brewery.kinds import CATEGORIES  # noqa: E402
from app.brewery.reminders import Ferment, schedule  # noqa: E402
from app.brewery.schemas import EquipmentCategory  # noqa: E402
from app.models import from_unix, unix  # noqa: E402
from app.recipes.calc import calc_recipe  # noqa: E402
from app.recipes.program import addition_slots, device_timers, program_steps, ru_num  # noqa: E402
from app.recipes.scale import scale_recipe  # noqa: E402


def program(recipe):
    return {"steps": [{k: s[k] for k in ("temp", "minutes", "watts", "boil")} for s in program_steps(recipe)],
            "timers": device_timers(recipe),
            "slots": [{"minutes": s["minutes"], "items": s["items"]} for s in addition_slots(recipe)]}


def ferment(case):
    """Где брожение партии: идущий этап, даты и цели этапов, «пора» и «похоже, закончилось»."""
    entries = [SimpleNamespace(kind=e["kind"], at=from_unix(e["at"]), value=e["value"]) for e in case["entries"]]
    return Ferment(case["plan"], from_unix(case["start"]), entries, from_unix(case["now"])).view()


def reminders(case):
    """Напоминания о брожении на момент now (reminders.py, schedule): ключ, когда, заголовок, текст, молча ли.
    createdAt записи — когда её внесли (нет — тогда же, когда замер); записи — по времени, как их читает Reminders."""
    entries = [SimpleNamespace(kind=e["kind"], at=from_unix(e["at"]), value=e.get("value"), text=e.get("text"),
                               created_at=from_unix(e.get("createdAt", e["at"]))) for e in case["entries"]]
    return [{"key": key, "at": unix(at), "title": title, "text": text, "silent": silent}
            for key, at, title, text, silent in schedule(case["plan"], from_unix(case["start"]), entries,
                                                         from_unix(case["now"]))]


def update_format():
    """Числа в текстах сервиса (ru_num): value и digits → строка."""
    path = os.path.join(SHARED, "format-cases.json")
    with open(path, encoding="utf-8") as f:
        cases = json.load(f)
    for case in cases:
        d = case["digits"]
        case["expected"] = ru_num(case["value"]) if d is None else ru_num(case["value"], d)
    write("format-cases.json", cases)
    print(f"format-cases.json: {len(cases)}")


def kinds():
    """Каталог видов оборудования — так, как его отдаёт GET /equipment/kinds (по схеме ответа)."""
    adapter = TypeAdapter(list[EquipmentCategory])
    return adapter.dump_python(adapter.validate_python(CATEGORIES), mode="json")


def write(name, data):
    with open(os.path.join(SHARED, name), "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def update(name, expected):
    path = os.path.join(SHARED, name)
    with open(path, encoding="utf-8") as f:
        cases = json.load(f)
    for case in cases:
        if "recipe" not in case:
            case["expected"] = expected(case)
        else:
            case["expected"] = expected(case["recipe"], case["to"]) if "to" in case else expected(case["recipe"])
    write(name, cases)
    print(f"{name}: {len(cases)}")


if __name__ == "__main__":
    update("calc-cases.json", calc_recipe)
    update("program-cases.json", program)
    update("scale-cases.json", lambda r, to: scale_recipe(r, to["volume"], to["efficiency"]))
    update("ferment-cases.json", ferment)
    update("reminder-cases.json", reminders)
    update_format()
    write("kinds.json", kinds())
    print("kinds.json")
