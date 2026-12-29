---

title: Performance
description: What Airlink needs, measured.
---

These numbers come from the load test in the repository, on a virtual machine with 4 cores and PostgreSQL 16 on the same machine. Your hardware gives other numbers.

## Idle

|                                | Memory |             CPU |
| :----------------------------- | -----: | --------------: |
| Daemon                         |  15 MB |             0 % |
| Panel, shortly after the start | 207 MB | 1.2 % of a core |
| Panel, after a while           | 133 MB |                 |
| PostgreSQL                     |  48 MB |                 |
| Caddy                          |  11 MB |                 |

## With 1,000 servers

|                                               |   Goal | Measured |
| :-------------------------------------------- | -----: | -------: |
| Reading requests of the API, 95 % faster than | 100 ms |    26 ms |
| The slowest kind of request, 95 % faster than | 100 ms |    68 ms |
| JavaScript for the first page, compressed     | 250 KB |   195 KB |

3,080 requests of the kinds that the panel uses most, ten at a time.

## In the browser

|                                           |                                    Measured |
| :---------------------------------------- | ------------------------------------------: |
| Console with about 1,000 lines per second | 59 pictures per second, longest pause 0.2 s |
| Opening a folder with 50,000 files        |                                       0.9 s |
| Filtering it                              |                                       33 ms |

## Measure it yourself

In a [development setup](../contributing/):

```bash
LOAD=1 tests/stack.sh e2e/load.spec.ts
```
