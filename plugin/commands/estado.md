---
description: Estado del RQ activo de dev-lite y qué falta para cerrarlo
---

Corré `node "${CLAUDE_PLUGIN_ROOT}/scripts/lite.mjs" estado` y resumí el resultado en pocas líneas: qué RQ está activo, y qué falta (OK de PROD, pasada de seguridad si toca rutas `sensible`, E2E del RQ, PR). Si no hay RQ activo, decilo y ofrecé abrir uno con `lite abrir`.
