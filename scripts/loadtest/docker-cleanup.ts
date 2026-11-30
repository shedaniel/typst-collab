// Removes the throw-away Linux benchmark container (lt-linux-bench) and nothing else.
const p = Bun.spawn(["docker", "rm", "-f", "lt-linux-bench"], { stdout: "inherit", stderr: "inherit" });
await p.exited;
