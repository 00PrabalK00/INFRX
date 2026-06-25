# InfrenceX CLI

> Local agentic coding companion powered by the decentralized InfrenceX model market.

InfrenceX CLI is a next-generation terminal user interface (TUI) and command-line tool that brings agentic software engineering capabilities directly to your local workspace. It acts as an autonomous or semi-autonomous development partner that can research your codebase, write clean code, execute test suites, run system diagnostics, and coordinate subagents.

---

## 📸 Interface Preview

Here is a preview of the interactive Ink-based Terminal User Interface (TUI):

![InfrenceX TUI Mockup](images/screenshot.jpg)

---

## 🚀 Key Features

*   **Interactive Ink TUI**: A rich, beautiful terminal session interface with real-time status indicators, token and cost tracking, active subagent counts, and multi-line command inputs.
*   **Decentralized Model Market**: Connects to the InfrenceX model marketplace. Select your preferred models and dynamically route requests.
*   **Automatic Failover**: If an active model provider fails or has zero active sellers, the CLI automatically selects the next available provider matching your cost criteria, preserving your conversation history seamlessly.
*   **Role-Aware Personas**: Swap system prompt preludes on-the-fly (`default`, `coder`, `researcher`, `sysadmin`, `reviewer`) to adapt the agent's behavior.
*   **Plan-First Mode**: Force the agent to outline and seek approval for a structural plan before executing file changes or command actions.
*   **Robust Diagnostic Suite (`doctor`)**: Quickly verify workspace safety, connectivity, environment configurations, and configuration validation.
*   **Extensible Extension Framework**: Automatically stages and loads localized **Skills** (prompt packs) and **Plugins** (ESM or Claude-format tools and commands).
*   **IDE JSON-RPC Bridge**: Stream events and synchronize workspace changes with IDE plugins.

---

## 🛠️ Installation

Get up and running instantly using our platform install scripts:

### Linux & macOS
```bash
curl -fsSL https://infrencex.com/install.sh | sh
```

### Windows (PowerShell)
```powershell
iwr -useb https://infrencex.com/install.ps1 | iex
```

### Manual Download
Download the bundled JavaScript binary directly:
```bash
curl -o infrencex https://infrencex.com/downloads/infrencex-cli.mjs
```

---

## ⚙️ Architecture & Execution Flow

The CLI leverages a modular workflow to bootstrap extensions, load configs, handle sessions, and execute the agent loop:

```mermaid
graph TD
    A[Start infrencex] --> B[Parse CLI Arguments & Load Config]
    B --> C[Bootstrap Extensions: Skills, ESM Plugins, Claude Plugins]
    C --> D{Subcommand Input?}
    D -- Yes --> E[Dispatch Static Subcommand]
    D -- No --> F[Start Interactive/Resume Session]
    
    F --> G[Render Ink TUI App]
    G --> H[Wait for User Prompt]
    H --> I[Execute Agent Loop]
    I --> J{Plan-First Mode?}
    J -- Yes --> K[Generate & Present Plan to User]
    K --> L[Run Tools after Approval]
    J -- No --> L
    
    L --> M{Provider Error / Off?}
    M -- Yes --> N[Failover: Auto-select Next Best Model Provider]
    N --> L
    M -- No --> O[Output Logs & Update Telemetry]
    O --> H
```

---

## 💻 CLI Commands

### Global Usage
```bash
infrencex [prompt]                    # Start interactive TUI session with optional prompt
infrencex exec "<task>"               # Run a single task non-interactively
infrencex resume [--last|session-id]  # Resume a local coding session
```

### Command Subcommands

| Command | Description |
| :--- | :--- |
| `init` | Run the first-time setup wizard to configure the gateway, API key, and default model. |
| `theme` | Switch CLI color theme (e.g. `dark`, `light`, `contrast`). |
| `login` / `logout` | Authenticate your CLI session with the InfrenceX marketplace. |
| `models` / `model` | Enumerate available models or inspect specific model capabilities and pricing. |
| `chat` | Initialize a direct, plain chat session without agent tools. |
| `receipts` | View past expenditures and cost receipts. |
| `config` | View or adjust global configurations. |
| `doctor` | Run deep environment, network, and registry checks. |
| `memory` | List or register persistent project-level context/memory. |
| `handoff` | Manage failover handoff packets. |
| `trust` | Verify security and platform signature parameters. |
| `sync` | Fetch the latest model pricing and seller availability. |
| `agents` | Manage active subagents running concurrently. |
| `skills` | Enumerate active custom skills. |
| `plugins` | Enumerate loaded ESM and Claude-format plugins. |
| `ads` | Check or manage ad campaign settings. |
| `persona` | Swap agent persona prompt override (e.g. `coder`, `researcher`, `sysadmin`, `reviewer`). |
| `plan` | Toggle plan-first constraint before any tool execution. |
| `tasks` | Show and monitor background execution tasks. |
| `route` | Test or override model routing paths. |
| `hooks` | List registered workspace hooks. |
| `checkpoints` | Check local workspace recovery checkpoints. |
| `recap` | Summarize the active workspace task progress and verification states. |
| `goal` | Configure or clear a persistent, long-running agent goal. |
| `sessions` | Combined dashboard of interactive + background sessions. |
| `usage` | Local telemetry breakdown of tool call counts, errors, and costs. |
| `schedule` | List active cron schedules. |
| `bridge` | Start the IDE JSON-RPC bridge server. |

---

## 💬 Interactive Slash Commands

Inside an active interactive session, you can input slash commands directly to query status or alter behavior:

*   `/help` - Show available interactive tools and commands.
*   `/status` - Display session info.
*   `/cost` - Display cumulative cost of the current session.
*   `/model [id]` - Swap to another model mid-conversation.
*   `/models` - List all workspace models.
*   `/memory` - Inspect/add project memory.
*   `/handoff` - Handle failover settings.
*   `/doctor` - Run interactive diagnostics.
*   `/login` - Re-authenticate credentials.
*   `/receipts` - Query cost receipts.
*   `/compact` - Toggle compact display mode for tight layouts.
*   `/clear` - Clear the terminal output buffer.
*   `/exit` - Terminate the session.

---

## 🔒 Security & Sandbox Modes

InfrenceX CLI executes local terminal actions and file modifications under user-configured permission constraints:
*   **Sandbox Policies**: Use `--sandbox <mode>` to enforce restrictions.
*   **Permissions Registry**: Control access to file reads, file writes, and shell command runs through standard workspace rules.
