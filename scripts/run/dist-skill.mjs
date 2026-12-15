import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const RELEASE_MANIFEST = [
  { sourceRel: 'LICENSE', targetPath: 'LICENSE', mode: '100644' },
  { sourceRel: 'ssh-easy-link/SKILL.md', targetPath: 'SKILL.md', mode: '100644' },
  { sourceRel: 'ssh-easy-link/docs/real-machine-checklist.md', targetPath: 'docs/real-machine-checklist.md', mode: '100644' },
  { sourceRel: 'ssh-easy-link/dist/ssh-easy-link.exe', targetPath: 'dist/ssh-easy-link.exe', mode: '100755' },
  { sourceRel: 'ssh-easy-link/dist/ssh-easy-link-linux-x64', targetPath: 'dist/ssh-easy-link-linux-x64', mode: '100755' },
  { sourceRel: 'ssh-easy-link/dist/ssh-easy-link-darwin-arm64', targetPath: 'dist/ssh-easy-link-darwin-arm64', mode: '100755' },
];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const run = (args, input) => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM)$/.test(key)) delete env[key];
  const result = spawnSync('git', args, { cwd: root, env, input, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed (${result.status}): ${(result.stderr || result.stdout).trim()}`);
  return result.stdout.trim();
};
const treeOf = (ref) => run(['rev-parse', '--verify', `${ref}^{tree}`]);
const commitOf = (ref) => run(['rev-parse', '--verify', `${ref}^{commit}`]);

async function main() {
  const args = process.argv.slice(2);
  let tag;
  let rebuild = false;
  let forceTag = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tag' && args[i + 1]) tag = args[++i];
    else if (args[i] === '--rebuild') rebuild = true;
    else if (args[i] === '--force-tag') forceTag = true;
    else throw new Error(`Unknown or incomplete argument: ${args[i]}`);
  }
  const pkg = JSON.parse(await readFile(path.join(root, 'ssh-easy-link/package.json'), 'utf8'));
  tag ??= `skill-v${pkg.version}`;
  if (tag.startsWith('v')) throw new Error('Tags starting with v are reserved for source releases. Use skill-v<version>.');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(tag) || tag.includes('..') || tag.endsWith('.lock')) throw new Error(`Invalid tag: ${tag}`);

  const buildArgs = ['ssh-easy-link/scripts/build.mjs', '--all', ...(!rebuild ? ['--if-needed'] : [])];
  const build = spawnSync(process.execPath, buildArgs, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (build.status !== 0) throw new Error(`Build failed with exit code ${build.status}`);

  const entries = [];
  for (const item of RELEASE_MANIFEST) {
    const file = path.join(root, item.sourceRel);
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) throw new Error(`Invalid release source: ${item.sourceRel}`);
    if (/ssh-easy-link-e2etest|~/.test(item.sourceRel)) throw new Error(`Forbidden release source: ${item.sourceRel}`);
    const bytes = await readFile(file);
    const oid = run(['hash-object', '-w', '--', file]);
    entries.push({ ...item, size: stat.size, oid, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  const makeTree = (children) => run(['mktree'], children.map(x => `${x.mode} ${x.mode === '040000' ? 'tree' : 'blob'} ${x.oid}\t${x.name}`).join('\n') + '\n');
  const docsTree = makeTree(entries.filter(x => x.targetPath.startsWith('docs/')).map(x => ({ name: x.targetPath.slice(5), ...x })));
  const distTree = makeTree(entries.filter(x => x.targetPath.startsWith('dist/')).map(x => ({ name: x.targetPath.slice(5), ...x })));
  const rootTree = makeTree([
    ...entries.filter(x => !x.targetPath.includes('/')).map(x => ({ name: x.targetPath, ...x })),
    { name: 'docs', mode: '040000', oid: docsTree },
    { name: 'dist', mode: '040000', oid: distTree },
  ]);

  const branch = 'refs/heads/skill-release';
  const existingBranch = run(['for-each-ref', '--format=%(objectname)', branch]);
  let commit;
  let reusedCommit = false;
  if (existingBranch && treeOf(branch) === rootTree) {
    commit = commitOf(branch);
    reusedCommit = true;
  } else {
    const commitArgs = ['commit-tree', rootTree];
    if (existingBranch) commitArgs.push('-p', existingBranch);
    commitArgs.push('-m', `chore(release): 发布 ssh-easy-link 技能包 ${tag}（含三平台单文件程序）`);
    commit = run(commitArgs);
    run(['update-ref', branch, commit, existingBranch]);
  }
  const tagRef = `refs/tags/${tag}`;
  let tagExisting = '';
  tagExisting = run(['for-each-ref', '--format=%(objectname)', tagRef]);
  if (tagExisting) {
    if (treeOf(tagRef) === rootTree) {
      commit = commitOf(tagRef);
    } else if (!forceTag) {
      throw new Error(`Tag ${tagRef} already exists with a different tree; pass --force-tag to replace it.`);
    } else {
      run(['update-ref', tagRef, commit, tagExisting]);
    }
  } else {
    run(['update-ref', tagRef, commit]);
  }
  process.stdout.write(`${JSON.stringify({ tag, commit, tree: rootTree, branch, reusedCommit, files: entries.map(({ targetPath, mode, size, oid, sha256 }) => ({ path: targetPath, mode, size, oid, sha256 })) }, null, 2)}\n`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
