"""Настоящий агент (agent/agent: Controller и Link) с имитацией пивоварни (FakeBrewery) — для дымовых тестов
хаба на Node: та же сборка, что Agent в service/tests/support.py, только отдельным процессом. `python -m agent`
для этого не годится: он берёт настоящую пивоварню из devices.json.

Запуск (PYTHONPATH — папка agent): python fake_agent.py <адрес /api/agent> <токен> <файл памяти агента>
Управление — JSON по строке в stdin, ответ — JSON по строке в stdout с тем же id:
  {"id": 1, "op": "online"}                   пивоварня на связи
  {"id": 2, "op": "push", "dps": {"10": 250}} пивоварня прислала DP
  {"id": 3, "op": "writes"}                   → {"id": 3, "writes": [...]} — что агент записал в пивоварню
  {"id": 4, "op": "buffer"}                   → {"id": 4, "buffer": n} — записей, ещё не подтверждённых сервисом
Первая строка stdout — {"ready": true}.
"""
import asyncio
import json
import sys
import threading

from agent.controller import Controller
from agent.fake import FakeBrewery
from agent.link import Link
from agent.state import Memory


def main():
    url, token, memory = sys.argv[1:4]
    brewery = FakeBrewery()
    controller = Controller(brewery, Memory(memory), reading_interval=0)
    box = {}

    def reply(msg):
        sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
        sys.stdout.flush()

    def control():
        for line in sys.stdin:
            req = json.loads(line)
            op, out = req.get("op"), {"id": req.get("id")}
            if op == "online":
                brewery.set_online(True)
            elif op == "push":
                brewery.push(req["dps"])
            elif op == "writes":
                out["writes"] = brewery.writes
            elif op == "buffer":
                out["buffer"] = len(box["link"]._buffer)
            reply(out)

    async def run():
        box["link"] = Link(url, token, controller, {"tuyaId": "fake-easybrew", "name": "Имитация"}, "test",
                           backoff=(0.2, 0.5))
        threading.Thread(target=control, name="control", daemon=True).start()
        reply({"ready": True})
        await box["link"].run()

    asyncio.run(run())


if __name__ == "__main__":
    main()
