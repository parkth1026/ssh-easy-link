// Vite、Rolldown 和可选的 WASI 绑定共同限定版本。与子包 engines.node 同步。
export const REQUIRED_NODE_RANGE = '^20.19.0 || ^22.13.0 || >=23.5.0';

export function nodeSatisfies(versionString) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/u.exec(versionString);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return (major === 20 && minor >= 19)
    || (major === 22 && minor >= 13)
    || (major === 23 && minor >= 5)
    || major > 23;
}
