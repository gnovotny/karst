// A reduced launch protocol shared by the Node-descriptor and shared-memory launcher tests:
// gate admission, a synchronous checkpoint challenge and reply, then readiness.
import type { ChildChannels, LaunchChannelLayout, LaunchedProcess } from "../../src/index.js";

export const CHECKPOINT_LAYOUT: LaunchChannelLayout = Object.freeze([
  { name: "gate", direction: "to-child" },
  { name: "progress", direction: "from-child" },
  { name: "acknowledgement", direction: "to-child" },
  { name: "readiness", direction: "from-child" },
]);

export async function runCheckpointChild(channels: ChildChannels, token: string): Promise<void> {
  const gate = channels.readable("gate");
  gate.setEncoding("utf8");
  let admitted = "";
  for await (const chunk of gate) admitted += chunk as string;
  if (admitted !== `${token}\n`) throw new TypeError(`gate refused: ${JSON.stringify(admitted)}`);
  const challenge = `${token}:checkpoint\n`;
  channels.writeSync("progress", challenge);
  let response = "";
  const byte = new Uint8Array(1);
  while (!response.endsWith("\n") && response.length <= challenge.length) {
    const count = channels.receiveSync("acknowledgement", byte);
    if (count === 0) throw new Error("checkpoint parent disappeared");
    response += Buffer.from(byte.subarray(0, count)).toString("utf8");
  }
  if (response !== challenge) throw new TypeError("checkpoint response is invalid");
  channels.writeSync("readiness", `${token}:ready\n`);
}

async function readLine(launched: LaunchedProcess, name: string): Promise<string> {
  const stream = launched.readable(name);
  stream.setEncoding("utf8");
  let text = "";
  for await (const chunk of stream) {
    text += chunk as string;
    if (text.endsWith("\n")) break;
  }
  return text;
}

export async function runCheckpointParent(launched: LaunchedProcess, token: string): Promise<string> {
  launched.writable("gate").end(`${token}\n`);
  const challenge = await readLine(launched, "progress");
  if (challenge !== `${token}:checkpoint\n`) throw new TypeError(`unexpected challenge ${challenge}`);
  launched.writable("acknowledgement").write(challenge);
  return readLine(launched, "readiness");
}
