# Skill Sync (T0 Proof of Concept)

Minimal Orca `trusted-worker` + components panel plugin that probes remote workspace command execution through `terminal.create`, `terminal.read`, and `terminal.close`.

See [README-POC.md](./README-POC.md) for instructions on loading and testing this plugin in a local Orca desktop client paired to a remote server.

## Verify locally (Node)

```sh
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
```
