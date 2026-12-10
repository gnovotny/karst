// A real SMTP dialogue on `node:net`, enough for nodemailer: greeting, EHLO, AUTH, envelope, DATA.
import { createServer, type Server, type Socket } from "node:net";

export interface ReceivedMail {
  readonly from: string;
  readonly to: readonly string[];
  readonly data: string;
  /** `user\0password` as the client sent it through `AUTH PLAIN`, when it authenticated. */
  readonly credentials: string | undefined;
}

export interface SmtpStub {
  readonly host: string;
  readonly port: number;
  readonly received: ReceivedMail[];
  /** Makes the next messages fail at `MAIL FROM`, as a server refusing delivery does. */
  refuseMail(refuse: boolean): void;
  /** Takes connections and never greets, as a dead or wedged server does. */
  goSilent(silent: boolean): void;
  close(): Promise<void>;
}

function serve(
  socket: Socket,
  stub: { received: ReceivedMail[]; refusing: boolean; silent: boolean },
) {
  socket.on("error", () => {});
  if (stub.silent) return;
  let buffered = "";
  let inData = false;
  let data: string[] = [];
  let from = "";
  let to: string[] = [];
  let credentials: string | undefined;
  socket.write("220 stub ESMTP\r\n");
  socket.on("data", (chunk) => {
    buffered += chunk.toString("utf8");
    for (;;) {
      const end = buffered.indexOf("\r\n");
      if (end === -1) return;
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 2);
      if (inData) {
        if (line === ".") {
          inData = false;
          stub.received.push({ from, to, data: data.join("\n"), credentials });
          data = [];
          socket.write("250 queued\r\n");
        } else {
          data.push(line);
        }
        continue;
      }
      const command = line.toUpperCase();
      if (command.startsWith("EHLO") || command.startsWith("HELO")) {
        socket.write("250-stub\r\n250 AUTH PLAIN\r\n");
      } else if (command.startsWith("AUTH PLAIN")) {
        const encoded = line.split(" ")[2] ?? "";
        credentials = Buffer.from(encoded, "base64").toString("utf8").replace(/^\0/u, "");
        socket.write("235 accepted\r\n");
      } else if (command.startsWith("MAIL FROM")) {
        from = line.slice(line.indexOf(":") + 1);
        to = [];
        socket.write(stub.refusing ? "550 refused\r\n" : "250 ok\r\n");
      } else if (command.startsWith("RCPT TO")) {
        to.push(line.slice(line.indexOf(":") + 1));
        socket.write("250 ok\r\n");
      } else if (command === "DATA") {
        inData = true;
        socket.write("354 go\r\n");
      } else if (command === "STARTTLS") {
        // As a server with no TLS answers, and it advertised none.
        socket.write("502 not implemented\r\n");
      } else if (command === "QUIT") {
        socket.end("221 bye\r\n");
      } else {
        socket.write("250 ok\r\n");
      }
    }
  });
}

/** `host`: any loopback address; 127.0.0.2 stands in for a server off this machine. */
export async function startSmtpStub(host = "127.0.0.1"): Promise<SmtpStub> {
  const state = { received: [] as ReceivedMail[], refusing: false, silent: false };
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    serve(socket, state);
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return {
    host,
    port: address.port,
    received: state.received,
    refuseMail(refuse) {
      state.refusing = refuse;
    },
    goSilent(silent) {
      state.silent = silent;
    },
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** The six-digit code in a received message. */
export function codeInMail(mail: ReceivedMail): string {
  const match = /\b\d{6}\b/u.exec(mail.data);
  if (match === null) throw new Error(`no code in: ${mail.data}`);
  return match[0];
}
