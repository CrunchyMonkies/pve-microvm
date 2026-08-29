# Compile-only Proxmox stubs

`perl -c` on `perl/PVE/MicroVM/Proxmod.pm` has to resolve the `use` lines at the
top of that file, and the real modules live in `libpve-common-perl` and
`libpve-access-control` — which are not installed on a developer's machine and
are not a build dependency of this package.

These stubs exist for that one check and nothing else. They are loaded, never
run: every call into them from `Proxmod.pm` is inside a sub body, so `perl -c`
compiles those calls without executing them. Do not grow them into a test
double — behaviour belongs in a real Proxmox host, and a stub that starts
answering questions is a stub that starts lying about them.

proxmod ships richer versions of `RESTHandler.pm` and `JSONSchema.pm` under
`t/lib/` for its own unit tests, including registration rules copied verbatim
from Proxmox. Read those if you need something that actually behaves.
