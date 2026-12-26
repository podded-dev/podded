# 3. The status report carries the machine's hardware facts

Status: accepted (ticket #130)

## Context

The model library has to say which models fit a machine. A model that is too big fails slowly (a long
download, then out of memory or a disk error), so the dashboard needs the machine's real size.

## Decision

Contract 2 `POST /api/agent/status` gets an optional `hardware` object, strict like the rest:

| Field | Meaning | Limits |
| --- | --- | --- |
| `ram_mb` | total RAM | whole number, 1 to 16 777 216 |
| `disk_free_mb` | free space where the model volume lives (`/var/lib`) | 0 to 1 073 741 824 |
| `cpu_cores` | CPU cores | 1 to 4096 |
| `gpu_count` | GPUs | 0 to 64 |
| `gpu_memory_mb` | total GPU memory; 0 when there is no GPU, or when it cannot be read without a vendor tool | 0 to 16 777 216, and 0 when `gpu_count` is 0 |

- Facts about the machine, never client content: whole numbers, no free text, no model names, no
  paths, no CPU model. An unknown field is refused like anywhere else in the contract.
- Optional, so an agent from before this change keeps working. A report without it leaves the stored
  value as it is.
- The agent reads files and the standard library only (`/proc/meminfo`, free space of `/var/lib`,
  `os.cpu_count`, GPU entries in `/proc` and `/sys`). It runs no command, and the dashboard cannot ask
  it to run one.
- The dashboard keeps only the latest values, in `installations.hardware`. History is not kept.
- The library never offers GPU memory as a way to fit a model until the installer can use a GPU.

## Consequences

- A machine that has not reported yet shows "unknown" in the library.
- Fixtures for the new field are in `contract/api/` (`status-request-ok-with-hardware.json`,
  `status-request-ok-with-gpu.json`, and `invalid-status-request-hardware-*.json`).
