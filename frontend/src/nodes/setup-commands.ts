/**
 * Copyable daemon install commands for a node.
 *
 * The panel serves the installer script and the daemon binary itself
 * (`/install/daemon.sh`, `/install/daemon.ps1`, `/install/daemon/<asset>`),
 * so the node only needs to reach the panel. Each command contains the daemon
 * key of the node in `AIRLINK_KEY`.
 */

export type NodeSetupValues = {
  panelUrl: string;
  id: number;
  name: string;
  address: string;
  port: number;
  sftpPort: number;
  key: string;
};

export type NodeSetupCommand = {
  id: string;
  label: string;
  hint: string;
  command: string;
};

function panelHost(panelUrl: string): string {
  try {
    return new URL(panelUrl).hostname;
  } catch {
    return panelUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  }
}

export function buildNodeSetupCommands(values: NodeSetupValues): NodeSetupCommand[] {
  const panelUrl = values.panelUrl.replace(/\/+$/, '');
  const host = panelHost(panelUrl);
  const header = `# ${values.name} (node #${values.id}) · panel ${panelUrl} · address ${values.address}`;

  const unix = [
    header,
    '# Run this in a terminal on the node machine (Linux or macOS).',
    '# As root with systemd it installs a service; otherwise it runs in the foreground.',
    `curl -fsSL "${panelUrl}/install/daemon.sh" -o /tmp/airlinkd-install.sh \\`,
    `  && sudo AIRLINK_PANEL="${panelUrl}" AIRLINK_KEY="${values.key}" AIRLINK_REMOTE="${host}" AIRLINK_PORT=${values.port} bash /tmp/airlinkd-install.sh`,
  ].join('\n');

  const windows = [
    header,
    '# Run this in PowerShell as Administrator on the node machine.',
    '# It downloads the daemon from this panel, writes .env and starts it. Keep the window open.',
    `$env:AIRLINK_PANEL = "${panelUrl}"`,
    `$env:AIRLINK_KEY = "${values.key}"`,
    `$env:AIRLINK_REMOTE = "${host}"`,
    `$env:AIRLINK_PORT = "${values.port}"`,
    `iwr -useb "${panelUrl}/install/daemon.ps1" -OutFile "$env:TEMP\\airlinkd-install.ps1"`,
    `& "$env:TEMP\\airlinkd-install.ps1"`,
  ].join('\n');

  return [
    {
      id: 'unix',
      label: 'Linux / macOS',
      hint: 'Installs to /opt/airlinkd with a systemd service when run with sudo on Linux. Otherwise it installs to ~/.airlinkd and runs in the foreground.',
      command: unix,
    },
    {
      id: 'windows',
      label: 'Windows · PowerShell',
      hint: 'Installs to C:\\ProgramData\\Airlinkd, writes .env there and starts the daemon in the foreground.',
      command: windows,
    },
  ];
}
