---
name: Import dependency installation
description: Handling security-filtered dependencies without migrating the imported stack.
---

Prefer compatible patched releases when a dependency is blocked, and inspect
the locked transitive dependencies if upgrading one package exposes another block.

**Why:** During import setup, the security registry blocked both the old frontend
tool and a locked Express dependency. The newest major frontend tool introduced
peer conflicts; a patched release on the existing major and an updated Express
resolved installation without a stack migration.

**How to apply:** Keep the existing stack during setup. Do not bypass the package
firewall or force incompatible peer dependencies to make installation succeed.
