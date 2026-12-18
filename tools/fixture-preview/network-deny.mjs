// This preload also runs in Next workers. IPC is permitted and IP sockets
// are refused before DNS resolution or connection. The validation wrapper
// independently denies all networking, including native child processes.
import net from "node:net";
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const normalized = Array.isArray(args[0]) ? args[0] : args;
  const first = normalized[0];
  const ipc = typeof first === "string" && first.startsWith("/")
    || first && typeof first === "object" && (first.path || first.fd !== undefined);
  if (!ipc) {
    process.stderr.write("Generated review build attempted a network connection.\n");
    throw new Error("Generated review has no build network access.");
  }
  return Reflect.apply(connect, this, args);
};
