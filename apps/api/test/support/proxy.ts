// TCP-прокси между агентом и сервисом (как Proxy в service/tests/support.py). frozen — данные агента принимаются
// и пропадают, как у зависшего сервиса; frozenDown — пропадают ответы сервиса (commit прошёл, ack не дошёл);
// drop() — оборвать все соединения.
import net from 'node:net'
import type { AddressInfo } from 'node:net'

export class Proxy {
  frozen = false
  frozenDown = false
  port = 0
  private server?: net.Server
  private sockets = new Set<net.Socket>()

  constructor(private readonly targetPort: number) {}

  async start() {
    this.server = net.createServer((client) => {
      const upstream = net.connect(this.targetPort, '127.0.0.1')
      for (const s of [client, upstream]) {
        this.sockets.add(s)
        s.on('close', () => this.sockets.delete(s))
        s.on('error', () => s.destroy())
      }
      client.on('data', (data) => {
        if (!this.frozen) upstream.write(data) // зависший сервис: принял и молчит
      })
      upstream.on('data', (data) => {
        if (!this.frozenDown) client.write(data)
      })
      client.on('close', () => upstream.destroy())
      upstream.on('close', () => client.destroy())
    })
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve))
    this.port = (this.server.address() as AddressInfo).port
    return this
  }

  drop() {
    for (const s of this.sockets) s.destroy()
  }

  async stop() {
    this.drop()
    await new Promise<void>(resolve => this.server?.close(() => resolve()) ?? resolve())
  }
}
