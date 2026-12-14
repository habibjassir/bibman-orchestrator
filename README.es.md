<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.png" />
  <img src="assets/logo-light.png" alt="Logo del pulpo de Bibman Orchestrator" width="128" height="128" />
</picture>

<br />

<img src="assets/BibmanOrchestratorBanner.jpg" alt="Bibman Orchestrator" width="680" />

<h4>Orquestación formal-first y gates de verificación con cero tokens.</h4>

<p>
  Coordina oleadas paralelas ordenadas por dependencias (<code>/orchestrator</code>) y exige contratos inmutables <code>LAWS</code>/<code>PROOF</code> de forma local (<code>/proofstack</code>).
</p>

[![CI](https://img.shields.io/github/actions/workflow/status/habibjassir/bibman-orchestrator/ci.yml?branch=main&style=flat&logo=githubactions&logoColor=white&label=CI&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/actions/workflows/ci.yml)
[![GitHub release](https://img.shields.io/github/v/release/habibjassir/bibman-orchestrator?style=flat&logo=github&logoColor=white&label=release&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/releases/latest)
[![GitHub downloads](https://img.shields.io/github/downloads/habibjassir/bibman-orchestrator/total?style=flat&logo=github&logoColor=white&label=downloads&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/releases)
[![GitHub stars](https://img.shields.io/github/stars/habibjassir/bibman-orchestrator?style=flat&logo=github&logoColor=white&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/stargazers)
[![Engines: Node · TS · Rust](https://img.shields.io/badge/engines-Node%20%C2%B7%20TS%20%C2%B7%20Rust-4214BD?style=flat&logo=rust&logoColor=white)](docs/engines-and-testing.md)
[![Provenance: Sigstore SLSA](https://img.shields.io/badge/provenance-Sigstore%20SLSA-4214BD?style=flat&logo=sigstore&logoColor=white)](docs/signing-and-verification.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-161616?style=flat)](LICENSE)
[![Language: English](https://img.shields.io/badge/language-English-4214BD?style=flat)](README.md)

<br />

[**Inicio rápido**](#inicio-rápido) &nbsp;&bull;&nbsp; [Prompts para empezar](docs/starter-prompts.md) &nbsp;&bull;&nbsp; [Flujos](docs/workflows.md) &nbsp;&bull;&nbsp; [Instalación](docs/installation.md) &nbsp;&bull;&nbsp; [Motores y tests](docs/engines-and-testing.md) &nbsp;&bull;&nbsp; [Releases](https://github.com/habibjassir/bibman-orchestrator/releases) &nbsp;&bull;&nbsp; [Contribuir](CONTRIBUTING.md)

</div>

---

## Qué hace

Bibman Orchestrator es un paquete portable de skills y verificación (fuente neutral en `src/`, empaquetada en un bundle por harness con `build/build.mjs`) que funciona **100 % en local** sin dependencias externas en tiempo de ejecución.

| Skill | Propósito | Flujo principal | Roles |
| :--- | :--- | :--- | :--- |
| **`/orchestrator`** | Orquestación en oleadas paralelas | Exploración paralela → plan + puerta de aprobación → oleadas disjuntas → verificación y revisión | `explorer`, `implementer`, `reviewer`, `verifier` |
| **`/proofstack`** | `LAWS` inmutables y gates con cero tokens | Congelado SHA-256 de leyes → edición acotada (`máx. 3` intentos) → auditoría con `check-receipt` | `lawgiver`, `worker-lite`, `formal-auditor` |
| **`/security-audit`** | Auditoría de seguridad adversarial read-only | Pre-escaneo 0-tokens → barrido paralelo → refutación de 4 pruebas → puente opcional a `bugfix` | `security-scout`, `security-auditor` |
| **`/telemetry`** | Visibilidad de modelos y telemetría de tokens | Modelos declarados vs. observados en transcripts + overhead offline progresivo (`L0`–`L4`) vs. tokens reales | CLI cero-tokens (`telemetry.mjs`) |

Ambos skills se combinan mediante **Law-Guided Waves** (`lawgiver` congela los contratos de cada oleada mientras `worker-lite` itera localmente contra el gate determinista). Consulta [docs/workflows.md](docs/workflows.md) para diagramas, playbooks y definición de roles.

---

## Inicio rápido

Instálalo en cualquier harness compatible con `agentskills.io`:

```bash
npx skills add habibjassir/bibman-orchestrator
```

### Versiones disponibles

| Canal | Versión | Estado | Notas del release | Descargas |
| :--- | :--- | :--- | :--- | :--- |
| **Estable (Recomendada)** | `v0.2.0` | Verificada y probada | [v0.2.0](https://github.com/habibjassir/bibman-orchestrator/releases/tag/v0.2.0) | [Antigravity `.zip`](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.2.0/bibman-orchestrator-antigravity-plugin.zip) |
| **Preview / Pre-release** | `v0.3.0-rc.3` | Candidata a release | [v0.3.0-rc.3](https://github.com/habibjassir/bibman-orchestrator/releases/tag/v0.3.0-rc.3) | [Claude Code](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.3.0-rc.3/bibman-orchestrator-claude-0.3.0-rc.3.zip) · [Antigravity](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.3.0-rc.3/bibman-orchestrator-antigravity-0.3.0-rc.3.zip) · [Otros harness](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.3.0-rc.3/bibman-orchestrator-agents-0.3.0-rc.3.zip) |

Desde `v0.3.0-rc.2`, cada release publica un zip por harness. Descarga solo el de tu harness:

| Harness | Archivo | Instalación |
| :--- | :--- | :--- |
| Claude Code | `bibman-orchestrator-claude-<versión>.zip` | Súbelo en la pantalla de plugins de la app de escritorio de Claude, o descomprímelo y ejecuta `/plugin marketplace add <carpeta>` y luego `/plugin install bibman-orchestrator@bibman` |
| Antigravity | `bibman-orchestrator-antigravity-<versión>.zip` | Descomprímelo en su propia carpeta dentro de `~/.gemini/config/plugins/` |
| Cualquier otro harness | `bibman-orchestrator-agents-<versión>.zip` | Descomprímelo en la raíz del proyecto (crea `.agents/`) |

`v0.2.0` solo incluye el zip de Antigravity: no lo cargues en Claude Code. Cada bundle trae `scripts/doctor.mjs`, que avisa si el bundle corre en el harness equivocado.

> **Nota:** `releases/latest` en GitHub sigue apuntando a la versión **Estable** verificada, mientras los tags con guion (`v0.3.0-rc.3`) se publican como *Pre-release*. Ten en cuenta que `npx skills add` instala la última revisión en `main`.

- **Antigravity (drop-in sin usar consola):** Descarga el `.zip` del canal que prefieras arriba (o desde [GitHub Releases](https://github.com/habibjassir/bibman-orchestrator/releases)) y descomprímelo dentro de `~/.gemini/config/plugins/` (la raíz del `.zip` ya contiene `plugin.json`, quedando a un nivel en `plugins/<carpeta>/plugin.json`).
- **Más proveedores y tiers personalizados:** Consulta [docs/installation.md](docs/installation.md) para Claude Code, `--target antigravity|claude|open-skills|dual`, presets y selección de motor (`node`, `ts`, `rust`).

---

## Uso

```text
/proofstack bugfix Fix race condition in token refresh without changing public types
```

```text
/orchestrator Implement multi-tenant rate limiting using Proofstack Law-Guided Waves
```

```text
/security-audit --diff develop
```

```text
/telemetry report
```

Para solicitudes completas por tipo de proyecto (un diseño web, una funcionalidad que cruza módulos, un bug, un refactor, una auditoría de seguridad) y cómo elegir modelos para una corrida, consulta [docs/starter-prompts.md](docs/starter-prompts.md) (en inglés; las solicitudes se pueden escribir en cualquier idioma).

---

## Guías y referencia

| Tema | Documento |
| :--- | :--- |
| Prompts para empezar, por tipo de proyecto | [docs/starter-prompts.md](docs/starter-prompts.md) |
| Flujos, diagramas, playbooks y roles de subagentes | [docs/workflows.md](docs/workflows.md) |
| Instalación por proveedor e instalador portable (`build/build.mjs`) | [docs/installation.md](docs/installation.md) |
| Motores (`Node`, `TS`, `Rust`), estructura del repo y comandos de prueba | [docs/engines-and-testing.md](docs/engines-and-testing.md) |
| Arquitectura y escudos deterministas | [docs/architecture.md](docs/architecture.md) |
| Checksums de releases, atestaciones Sigstore y verificación | [docs/signing-and-verification.md](docs/signing-and-verification.md) |
| Garantías locales y declaración de privacidad | [docs/privacy-policy.md](docs/privacy-policy.md) |
| Guía de contribuciones, convenciones y reporte de fallos | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Hoja de ruta e historial de cambios | [docs/roadmap.md](docs/roadmap.md) · [CHANGELOG.md](CHANGELOG.md) |
| Versión principal en inglés | [README.md](README.md) |

---

## Licencia

Publicado bajo la [Licencia MIT](LICENSE).
