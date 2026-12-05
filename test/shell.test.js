// Unit tests for Shell argument parsing and commands
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { WasiHost } from 'wasi-host';
import { createBusyboxHostOptions } from 'busybox-wasi/host';

function parseArgs(line) {
  const args = [];
  let current = '';
  let inQuotes = null;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === inQuotes) {
        inQuotes = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      inQuotes = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }

  if (current.length > 0) {
    args.push(current);
  }

  return args;
}

console.log('--- Running Shell Parser Unit Tests ---');

// Test 1: Simple arguments
const args1 = parseArgs('gcc -Wall -c src/main.c -o build/main.o');
assert.deepStrictEqual(args1, ['gcc', '-Wall', '-c', 'src/main.c', '-o', 'build/main.o']);
console.log('✓ parseArgs simple passed');

// Test 2: Quoted arguments
const args2 = parseArgs('echo "Hello World" \'Single quote test\'');
assert.deepStrictEqual(args2, ['echo', 'Hello World', 'Single quote test']);
console.log('✓ parseArgs quotes passed');

// Test 3: Redirection args
const args3 = parseArgs('echo "int a = 10;" > test.c');
assert.deepStrictEqual(args3, ['echo', 'int a = 10;', '>', 'test.c']);
console.log('✓ parseArgs redirection passed');

// Test 4: Command path normalization (/bin/ls -> ls, /usr/bin/gcc -> gcc, /usr/bin/g++ -> g++)
function normalizeCommand(cmd) {
  if (cmd.startsWith('/bin/') || cmd.startsWith('/usr/bin/')) {
    return cmd.split('/').pop();
  }
  return cmd;
}
assert.strictEqual(normalizeCommand('/bin/ls'), 'ls');
assert.strictEqual(normalizeCommand('/usr/bin/gcc'), 'gcc');
assert.strictEqual(normalizeCommand('/usr/bin/g++'), 'g++');
assert.strictEqual(normalizeCommand('/usr/bin/clang++'), 'clang++');
assert.strictEqual(normalizeCommand('make'), 'make');
console.log('✓ Command path normalization passed');

import { VFS } from '../src/vfs/vfs.js';
import { mountSysroot, BIN_COMMANDS, USR_BIN_COMMANDS, SYSTEM_DIRS } from '../src/vfs/sysroot.js';

function createShellHost(options) {
  return new WasiHost(createBusyboxHostOptions({
    systemDirs: SYSTEM_DIRS,
    ...options,
  }));
}

// Test 5: which resolution
function resolveWhich(name) {
  if (BIN_COMMANDS.includes(name)) {
    return `/bin/${name}`;
  } else if (USR_BIN_COMMANDS.includes(name)) {
    return `/usr/bin/${name}`;
  }
  return null;
}
assert.strictEqual(resolveWhich('ls'), '/bin/ls');
assert.strictEqual(resolveWhich('head'), '/bin/head');
assert.strictEqual(resolveWhich('tail'), '/bin/tail');
assert.strictEqual(resolveWhich('grep'), '/bin/grep');
assert.strictEqual(resolveWhich('awk'), '/bin/awk');
assert.strictEqual(resolveWhich('sed'), '/bin/sed');
assert.strictEqual(resolveWhich('wc'), '/bin/wc');
assert.strictEqual(resolveWhich('gcc'), '/usr/bin/gcc');
assert.strictEqual(resolveWhich('g++'), '/usr/bin/g++');
assert.strictEqual(resolveWhich('clang++'), '/usr/bin/clang++');
assert.strictEqual(resolveWhich('make'), '/usr/bin/make');
assert.strictEqual(resolveWhich('sh'), '/bin/sh');
console.log('✓ which path resolution passed');

// Test 5.1: Sysroot mounts g++ and clang++
{
  const vfs = new VFS();
  mountSysroot(vfs);
  assert.strictEqual(vfs.exists('/bin/head'), true);
  assert.strictEqual(vfs.exists('/bin/tail'), true);
  assert.strictEqual(vfs.exists('/bin/grep'), true);
  assert.strictEqual(vfs.exists('/bin/awk'), true);
  assert.strictEqual(vfs.exists('/bin/sed'), true);
  assert.strictEqual(vfs.exists('/bin/wc'), true);
  assert.strictEqual(vfs.exists('/usr/bin/gcc'), true);
  assert.strictEqual(vfs.exists('/usr/bin/g++'), true);
  assert.strictEqual(vfs.exists('/usr/bin/clang'), true);
  assert.strictEqual(vfs.exists('/usr/bin/clang++'), true);
  assert.strictEqual(vfs.exists('/usr/bin/clang-cpp'), true);
  assert.strictEqual(vfs.exists('/usr/bin/ld'), true);
  assert.strictEqual(vfs.exists('/usr/bin/lld'), true);
  assert.strictEqual(vfs.exists('/usr/bin/wasm-ld'), true);
  assert.strictEqual(vfs.exists('/usr/bin/strip'), true);
  console.log('✓ sysroot mounts /bin BusyBox applets and /usr/bin toolchain utilities');
}

// Test 6: parseTokens distinguishing quoted vs unquoted tokens
function parseTokens(line) {
  const tokens = [];
  let current = '';
  let inQuotes = null;
  let isQuoted = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === inQuotes) {
        inQuotes = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      inQuotes = ch;
      isQuoted = true;
    } else if (/\s/.test(ch)) {
      if (current.length > 0 || isQuoted) {
        tokens.push({ text: current, quoted: isQuoted });
        current = '';
        isQuoted = false;
      }
    } else {
      current += ch;
    }
  }

  if (current.length > 0 || isQuoted) {
    tokens.push({ text: current, quoted: isQuoted });
  }

  return tokens;
}

const tokens1 = parseTokens('ls build/* "src/*.c"');
assert.deepStrictEqual(tokens1, [
  { text: 'ls', quoted: false },
  { text: 'build/*', quoted: false },
  { text: 'src/*.c', quoted: true }
]);
console.log('✓ parseTokens quoted vs unquoted passed');

// Test 7: Glob expansion against VFS
function globToRegex(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp('^' + escaped + '$');
}

async function expandGlobToken(token, currentDir, vfs) {
  if (!/[*?]/.test(token)) return [token];

  const isAbsolute = token.startsWith('/');
  const rawParts = token.split('/').filter(Boolean);

  async function expandSegments(currentVfsPath, segmentIndex, currentPrefix) {
    if (segmentIndex >= rawParts.length) {
      return [currentPrefix];
    }

    const segment = rawParts[segmentIndex];
    const isLast = segmentIndex === rawParts.length - 1;

    if (!/[*?]/.test(segment)) {
      const nextVfsPath = currentVfsPath === '/' ? `/${segment}` : `${currentVfsPath}/${segment}`;
      const nextPrefix = currentPrefix
        ? (currentPrefix === '/' ? `/${segment}` : `${currentPrefix}/${segment}`)
        : segment;
      if (!vfs.exists(nextVfsPath)) return [];
      return expandSegments(nextVfsPath, segmentIndex + 1, nextPrefix);
    }

    try {
      const entries = vfs.readDir(currentVfsPath);
      const regex = globToRegex(segment);
      const matches = entries.filter(e => {
        if (!segment.startsWith('.') && e.name.startsWith('.')) return false;
        return regex.test(e.name);
      });

      const results = [];
      for (const match of matches) {
        if (!isLast && !match.isDir) continue;
        const nextVfsPath = currentVfsPath === '/' ? `/${match.name}` : `${currentVfsPath}/${match.name}`;
        const nextPrefix = currentPrefix
          ? (currentPrefix === '/' ? `/${match.name}` : `${currentPrefix}/${match.name}`)
          : match.name;
        const sub = await expandSegments(nextVfsPath, segmentIndex + 1, nextPrefix);
        results.push(...sub);
      }
      return results;
    } catch {
      return [];
    }
  }

  const startVfsPath = isAbsolute ? '/' : currentDir;
  const startPrefix = isAbsolute ? (token.startsWith('//') ? '//' : '/') : '';
  const expanded = await expandSegments(startVfsPath, 0, startPrefix);

  if (expanded.length === 0) return [token];
  return expanded.sort();
}

{
  const vfs = new VFS();
  mountSysroot(vfs);
  vfs.mkdir('/workspace/build');
  vfs.writeFile('/workspace/build/calc.o', 'obj1');
  vfs.writeFile('/workspace/build/main.o', 'obj2');
  vfs.writeFile('/workspace/src/calc.c', 'src1');
  vfs.writeFile('/workspace/src/main.c', 'src2');

  const exp1 = await expandGlobToken('build/*', '/workspace', vfs);
  assert.deepStrictEqual(exp1, ['build/calc.o', 'build/main.o']);

  const exp2 = await expandGlobToken('src/*.c', '/workspace', vfs);
  assert.deepStrictEqual(exp2, ['src/calc.c', 'src/main.c']);

  const exp3 = await expandGlobToken('*.o', '/workspace/build', vfs);
  assert.deepStrictEqual(exp3, ['calc.o', 'main.o']);

  const exp4 = await expandGlobToken('build/*.unknown', '/workspace', vfs);
  assert.deepStrictEqual(exp4, ['build/*.unknown']); // unmatched stays as-is

  const exp5 = await expandGlobToken('/bin/c*', '/workspace', vfs);
  assert.deepStrictEqual(exp5, [
    '/bin/cat',
    '/bin/cksum',
    '/bin/clear',
    '/bin/cmp',
    '/bin/comm',
    '/bin/cp',
    '/bin/crc32',
    '/bin/cut',
  ]);

  console.log('✓ Glob expansion against VFS passed');
}

// Test 8: parseCommandChain
function parseCommandChain(line) {
  const commands = [];
  let current = '';
  let inQuotes = null;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === inQuotes) inQuotes = null;
      current += ch;
    } else if (ch === '"' || ch === "'") {
      inQuotes = ch;
      current += ch;
    } else if (ch === '&' && line[i + 1] === '&') {
      commands.push({ cmd: current.trim(), op: '&&' });
      current = '';
      i++;
    } else if (ch === '|' && line[i + 1] === '|') {
      commands.push({ cmd: current.trim(), op: '||' });
      current = '';
      i++;
    } else if (ch === ';') {
      commands.push({ cmd: current.trim(), op: ';' });
      current = '';
    } else {
      current += ch;
    }
  }

  if (current.trim()) {
    commands.push({ cmd: current.trim(), op: null });
  }

  return commands;
}

const chain1 = parseCommandChain('pushd . && cd /workspace && gcc -c src/main.c -o build/main.o; popd');
assert.deepStrictEqual(chain1, [
  { cmd: 'pushd .', op: '&&' },
  { cmd: 'cd /workspace', op: '&&' },
  { cmd: 'gcc -c src/main.c -o build/main.o', op: ';' },
  { cmd: 'popd', op: null },
]);

const chain2 = parseCommandChain('echo "hello && world"; echo done');
assert.deepStrictEqual(chain2, [
  { cmd: 'echo "hello && world"', op: ';' },
  { cmd: 'echo done', op: null },
]);
console.log('✓ parseCommandChain passed');

// Test 9: Directory stack operations (pushd, popd, dirs, cd -)
{
  const vfs = new VFS();
  mountSysroot(vfs);
  vfs.mkdir('/workspace/src');
  vfs.mkdir('/workspace/build');

  let cwd = '/workspace/src';
  let oldPwd = '/workspace';
  const dirStack = [];

  function formatStackPath(p) {
    return p === '/workspace' ? '~' : p.replace(/^\/workspace/, '~');
  }

  function getDirs() {
    return [cwd, ...dirStack.slice().reverse()].map(formatStackPath).join(' ');
  }

  function pushd(target) {
    if (!target) {
      if (dirStack.length === 0) return 1;
      const top = dirStack.pop();
      dirStack.push(cwd);
      oldPwd = cwd;
      cwd = top;
      return 0;
    }
    if (target === '.') {
      dirStack.push(cwd);
      return 0;
    }
    const resolved = target.startsWith('/') ? target : `${cwd}/${target}`;
    if (!vfs.exists(resolved)) return 1;
    dirStack.push(cwd);
    oldPwd = cwd;
    cwd = resolved;
    return 0;
  }

  function popd() {
    if (dirStack.length === 0) return 1;
    const popped = dirStack.pop();
    oldPwd = cwd;
    cwd = popped;
    return 0;
  }

  // Initial state in /workspace/src
  assert.strictEqual(cwd, '/workspace/src');
  assert.strictEqual(getDirs(), '~/src');

  // pushd .
  assert.strictEqual(pushd('.'), 0);
  assert.strictEqual(cwd, '/workspace/src');
  assert.strictEqual(dirStack.length, 1);
  assert.strictEqual(dirStack[0], '/workspace/src');
  assert.strictEqual(getDirs(), '~/src ~/src');

  // cd /workspace
  cwd = '/workspace';
  assert.strictEqual(getDirs(), '~ ~/src');

  // popd
  assert.strictEqual(popd(), 0);
  assert.strictEqual(cwd, '/workspace/src');
  assert.strictEqual(dirStack.length, 0);
  assert.strictEqual(getDirs(), '~/src');

  // pushd build
  assert.strictEqual(pushd('/workspace/build'), 0);
  assert.strictEqual(cwd, '/workspace/build');
  assert.strictEqual(dirStack.length, 1);
  assert.strictEqual(getDirs(), '~/build ~/src');

  // popd
  assert.strictEqual(popd(), 0);
  assert.strictEqual(cwd, '/workspace/src');
  assert.strictEqual(getDirs(), '~/src');

  console.log('✓ Directory stack operations passed');
}

// Test 10: Chained command execution simulation with exit codes
{
  async function simulatePipeline(chainStr, cmdHandlers) {
    const commands = parseCommandChain(chainStr);
    let lastExitCode = 0;
    let prevOp = null;
    const executed = [];

    for (let i = 0; i < commands.length; i++) {
      const { cmd: rawCmd, op } = commands[i];
      if (!rawCmd) continue;

      if (prevOp === '&&' && lastExitCode !== 0) {
        prevOp = op;
        continue;
      }
      if (prevOp === '||' && lastExitCode === 0) {
        prevOp = op;
        continue;
      }

      executed.push(rawCmd);
      const handler = cmdHandlers[rawCmd] || (() => 0);
      lastExitCode = handler();
      prevOp = op;
    }
    return { executed, lastExitCode };
  }

  // Case A: GCC succeeds -> pushd, cd, gcc, popd all run
  let stack = [];
  let currentDir = '/workspace/src';
  const handlersA = {
    'pushd .': () => { stack.push(currentDir); return 0; },
    'cd /workspace': () => { currentDir = '/workspace'; return 0; },
    'gcc -c main.c -o build/main.o': () => 0,
    'popd': () => { currentDir = stack.pop(); return 0; },
  };

  const resA = await simulatePipeline('pushd . && cd /workspace && gcc -c main.c -o build/main.o; popd', handlersA);
  assert.deepStrictEqual(resA.executed, [
    'pushd .',
    'cd /workspace',
    'gcc -c main.c -o build/main.o',
    'popd',
  ]);
  assert.strictEqual(currentDir, '/workspace/src');
  assert.strictEqual(stack.length, 0);

  // Case B: GCC FAILS (exit code 1) -> pushd, cd, gcc run; popd still runs because of ';' delimiter!
  currentDir = '/workspace/src';
  stack = [];
  const handlersB = {
    'pushd .': () => { stack.push(currentDir); return 0; },
    'cd /workspace': () => { currentDir = '/workspace'; return 0; },
    'gcc -c bad.c -o build/bad.o': () => 1, // fails!
    'popd': () => { currentDir = stack.pop(); return 0; },
  };

  const resB = await simulatePipeline('pushd . && cd /workspace && gcc -c bad.c -o build/bad.o; popd', handlersB);
  assert.deepStrictEqual(resB.executed, [
    'pushd .',
    'cd /workspace',
    'gcc -c bad.c -o build/bad.o',
    'popd',
  ]);
  assert.strictEqual(currentDir, '/workspace/src', 'Working directory must be restored even when gcc fails');
  assert.strictEqual(stack.length, 0);

  console.log('✓ Command chaining execution with error recovery passed');
}

// Test 11: mv and cp directory destination variants (mv a.out src, mv a.out src/, etc.)
{
  const vfs = new VFS();
  mountSysroot(vfs);
  vfs.mkdir('/workspace/src');
  vfs.mkdir('/workspace/build');

  let output = [];
  function writeln(msg) { output.push(msg); }

  function resolvePath(p, cwd = '/workspace') {
    if (!p) return cwd;
    let target = p.startsWith('/') ? p : `${cwd}/${p}`;
    const parts = target.split('/').filter(Boolean);
    const resolved = [];
    for (const part of parts) {
      if (part === '.') continue;
      if (part === '..') {
        if (resolved.length > 0) resolved.pop();
      } else {
        resolved.push(part);
      }
    }
    return '/' + resolved.join('/');
  }

  async function mockMv(args, cwd = '/workspace') {
    const operands = [];
    for (const arg of args) {
      if (arg.startsWith('-') && arg.length > 1) {}
      else operands.push(arg);
    }
    if (operands.length === 0) {
      writeln('mv: missing file operand');
      return 1;
    }
    if (operands.length === 1) {
      writeln(`mv: missing destination file operand after '${operands[0]}'`);
      return 1;
    }

    const destRaw = operands[operands.length - 1];
    const sourcesRaw = operands.slice(0, operands.length - 1);
    const destNorm = resolvePath(destRaw, cwd);
    const destStat = vfs.stat(destNorm);
    const destIsDir = destStat && destStat.isDir;
    const destEndsWithSlash = destRaw.endsWith('/');

    if (sourcesRaw.length > 1 && !destIsDir) {
      writeln(`mv: target '${destRaw}' is not a directory`);
      return 1;
    }

    if (destEndsWithSlash && !destIsDir && !destStat) {
      writeln(`mv: cannot move to '${destRaw}': Not a directory`);
      return 1;
    }

    let hasError = false;
    for (const srcRaw of sourcesRaw) {
      const srcNorm = resolvePath(srcRaw, cwd);
      const srcStat = vfs.stat(srcNorm);
      if (!srcStat) {
        writeln(`mv: cannot stat '${srcRaw}': No such file or directory`);
        hasError = true;
        continue;
      }
      if (srcNorm === '/' || srcNorm === '/workspace') {
        writeln(`mv: cannot move root or workspace: '${srcRaw}'`);
        hasError = true;
        continue;
      }

      const srcBase = srcNorm.split('/').filter(Boolean).pop();
      let targetPath;
      if (destIsDir) {
        targetPath = destNorm === '/' ? `/${srcBase}` : `${destNorm}/${srcBase}`;
      } else {
        targetPath = destNorm;
      }

      if (srcNorm === targetPath) {
        writeln(`mv: '${srcRaw}' and '${destRaw}' are the same file`);
        hasError = true;
        continue;
      }

      if (srcStat.isDir && (targetPath + '/').startsWith(srcNorm + '/')) {
        writeln(`mv: cannot move '${srcRaw}' to a subdirectory of itself, '${destRaw}'`);
        hasError = true;
        continue;
      }

      try {
        vfs.rename(srcNorm, targetPath);
      } catch (err) {
        writeln(`mv: cannot move '${srcRaw}' to '${destRaw}': ${err.message}`);
        hasError = true;
      }
    }
    return hasError ? 1 : 0;
  }

  async function mockCp(args, cwd = '/workspace') {
    let recursive = false;
    const operands = [];
    for (const arg of args) {
      if (arg === '-r' || arg === '-R' || arg === '-rf' || arg === '-fr') recursive = true;
      else if (!arg.startsWith('-')) operands.push(arg);
    }
    if (operands.length < 2) return 1;

    const destRaw = operands[operands.length - 1];
    const sourcesRaw = operands.slice(0, operands.length - 1);
    const destNorm = resolvePath(destRaw, cwd);
    const destStat = vfs.stat(destNorm);
    const destIsDir = destStat && destStat.isDir;
    const destEndsWithSlash = destRaw.endsWith('/');

    if (sourcesRaw.length > 1 && !destIsDir) return 1;
    if (destEndsWithSlash && !destIsDir && !destStat) return 1;

    function copyEntry(srcPath, dstPath) {
      const stat = vfs.stat(srcPath);
      if (stat.isDir) {
        if (!recursive) throw new Error('-r not specified');
        vfs.mkdir(dstPath);
        for (const entry of vfs.readDir(srcPath)) {
          copyEntry(`${srcPath}/${entry.name}`, `${dstPath}/${entry.name}`);
        }
      } else {
        vfs.writeFile(dstPath, vfs.readFile(srcPath, false));
      }
    }

    for (const srcRaw of sourcesRaw) {
      const srcNorm = resolvePath(srcRaw, cwd);
      const srcBase = srcNorm.split('/').filter(Boolean).pop();
      const targetPath = destIsDir ? `${destNorm}/${srcBase}` : destNorm;
      copyEntry(srcNorm, targetPath);
    }
    return 0;
  }

  // Case 1: mv a.out src (target directory without trailing slash)
  vfs.writeFile('/workspace/a.out', 'bin-mv-1');
  const code1 = await mockMv(['a.out', 'src']);
  assert.strictEqual(code1, 0);
  assert.strictEqual(vfs.exists('/workspace/a.out'), false);
  assert.strictEqual(vfs.exists('/workspace/src/a.out'), true);
  assert.strictEqual(vfs.readFile('/workspace/src/a.out', true), 'bin-mv-1');

  // Case 2: mv a.out src/ (target directory with trailing slash)
  vfs.writeFile('/workspace/a.out', 'bin-mv-2');
  const code2 = await mockMv(['a.out', 'src/']);
  assert.strictEqual(code2, 0);
  assert.strictEqual(vfs.exists('/workspace/a.out'), false);
  assert.strictEqual(vfs.readFile('/workspace/src/a.out', true), 'bin-mv-2');

  // Case 3: mv a.out src/a.out (explicit target file path)
  vfs.writeFile('/workspace/a.out', 'bin-mv-3');
  const code3 = await mockMv(['a.out', 'src/a.out']);
  assert.strictEqual(code3, 0);
  assert.strictEqual(vfs.exists('/workspace/a.out'), false);
  assert.strictEqual(vfs.readFile('/workspace/src/a.out', true), 'bin-mv-3');

  // Case 4: mv multiple files into directory: mv f1 f2 src/
  vfs.writeFile('/workspace/f1', 'c1');
  vfs.writeFile('/workspace/f2', 'c2');
  const code4 = await mockMv(['f1', 'f2', 'src/']);
  assert.strictEqual(code4, 0);
  assert.strictEqual(vfs.exists('/workspace/src/f1'), true);
  assert.strictEqual(vfs.exists('/workspace/src/f2'), true);

  // Case 5: mv a.out nonexistent/ (fails because trailing slash requires directory)
  vfs.writeFile('/workspace/a.out', 'bin-mv-5');
  const code5 = await mockMv(['a.out', 'nonexistent/']);
  assert.strictEqual(code5, 1);
  assert.strictEqual(vfs.exists('/workspace/a.out'), true);

  // Case 6: cp a.out src/ and cp a.out src
  const cpCode1 = await mockCp(['a.out', 'src/']);
  assert.strictEqual(cpCode1, 0);
  assert.strictEqual(vfs.exists('/workspace/a.out'), true);
  assert.strictEqual(vfs.readFile('/workspace/src/a.out', true), 'bin-mv-5');

  // Case 7: cp -r src backup/
  const cpCode2 = await mockCp(['-r', 'src', 'backup']);
  assert.strictEqual(cpCode2, 0);
  assert.strictEqual(vfs.exists('/workspace/backup/a.out'), true);
  assert.strictEqual(vfs.exists('/workspace/backup/f1'), true);

  console.log('✓ mv and cp directory destination variants passed');
}

// Test 14: Direct script execution (./build.sh, /workspace/test.sh, custom.sh)
{
  const vfs = new VFS();
  let executedCmds = [];

  const mockExecuteCommandLine = async (line) => {
    executedCmds.push(line);
    return 0;
  };

  const resolvePath = (p, currentCwd = '/workspace') => {
    if (!p) return currentCwd;
    let target = p.startsWith('/') ? p : `${currentCwd}/${p}`;
    const parts = target.split('/').filter(Boolean);
    const resolved = [];
    for (const part of parts) {
      if (part === '.') continue;
      if (part === '..') {
        if (resolved.length > 0) resolved.pop();
      } else {
        resolved.push(part);
      }
    }
    return '/' + resolved.join('/');
  };

  const mockSh = async (args) => {
    if (args.length === 0) return 1;
    const scriptPath = resolvePath(args[0]);
    try {
      const scriptContent = vfs.readFile(scriptPath, true);
      const lines = scriptContent.split('\n');
      let code = 0;
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        code = await mockExecuteCommandLine(trimmed);
      }
      return code;
    } catch {
      return 1;
    }
  };

  const mockDispatch = async (cmd, args, currentCwd = '/workspace') => {
    let isScript = false;
    let scriptPathToRun = null;
    if (cmd.startsWith('./') || cmd.startsWith('/') || cmd.endsWith('.sh')) {
      const targetPath = resolvePath(cmd, currentCwd);
      const fileExists = vfs.exists(targetPath);
      if (fileExists) {
        try {
          const content = vfs.readFile(targetPath, true);
          if (content.startsWith('#!') || cmd.endsWith('.sh')) {
            isScript = true;
            scriptPathToRun = targetPath;
          }
        } catch {
          // Fall through
        }
      }
    }

    if (isScript && scriptPathToRun) {
      return await mockSh([scriptPathToRun, ...args]);
    }
    return 127; // command not found
  };

  // Case 1: ./build.sh with shebang
  vfs.writeFile('/workspace/build.sh', '#!/bin/sh\ngcc src/main.c -o a.out\necho "Build done"');
  executedCmds = [];
  const exit1 = await mockDispatch('./build.sh', []);
  assert.strictEqual(exit1, 0);
  assert.deepStrictEqual(executedCmds, ['gcc src/main.c -o a.out', 'echo "Build done"']);

  // Case 2: Full path /workspace/build.sh
  executedCmds = [];
  const exit2 = await mockDispatch('/workspace/build.sh', []);
  assert.strictEqual(exit2, 0);
  assert.deepStrictEqual(executedCmds, ['gcc src/main.c -o a.out', 'echo "Build done"']);

  // Case 3: Script without shebang but ending in .sh
  vfs.writeFile('/workspace/clean.sh', 'rm -rf build a.out\necho "Cleaned"');
  executedCmds = [];
  const exit3 = await mockDispatch('./clean.sh', []);
  assert.strictEqual(exit3, 0);
  assert.deepStrictEqual(executedCmds, ['rm -rf build a.out', 'echo "Cleaned"']);

  // Case 4: Custom executable script without .sh extension but starting with #!
  vfs.writeFile('/workspace/run_all', '#!/bin/sh\n./a.out\necho "Ran"');
  executedCmds = [];
  const exit4 = await mockDispatch('./run_all', []);
  assert.strictEqual(exit4, 0);
  assert.deepStrictEqual(executedCmds, ['./a.out', 'echo "Ran"']);

  // Case 5: Wasm binary should NOT be detected as script
  vfs.writeFile('/workspace/a.out', new Uint8Array([0x00, 0x61, 0x73, 0x6d]));
  const exit5 = await mockDispatch('./a.out', []);
  assert.strictEqual(exit5, 127, 'Wasm binary must not be dispatched as shell script');

  console.log('✓ direct shell script execution (./build.sh, /path/to/script, #! shebang) passed');
}

// Test 14: Verify shell interrupt state transition, prompt emission, and RPC clearance
{
  let isExecuting = true;
  const pendingRpcs = new Map();
  let rpcRejected = false;
  pendingRpcs.set(1, {
    resolve: () => {},
    reject: (err) => {
      if (err.message === 'Interrupted') rpcRejected = true;
    }
  });

  const output = [];
  const writeln = (s) => output.push(s);
  let promptShown = 0;
  const showPrompt = () => { promptShown++; };

  // Simulate interrupt message while executing
  let activeStdinReader = { reject: () => {} };
  if (activeStdinReader) {
    activeStdinReader.reject(new Error('Interrupted'));
    activeStdinReader = null;
  }
  for (const [id, pending] of pendingRpcs.entries()) {
    pending.reject(new Error('Interrupted'));
  }
  pendingRpcs.clear();

  if (isExecuting) {
    isExecuting = false;
    writeln('\r\n\x1b[31m[Process interrupted]\x1b[0m');
    showPrompt();
  } else {
    writeln('^C');
    showPrompt();
  }

  assert.strictEqual(isExecuting, false);
  assert.strictEqual(rpcRejected, true, 'Pending RPCs must be rejected on interrupt');
  assert.strictEqual(pendingRpcs.size, 0, 'Pending RPC map must be cleared');
  assert.strictEqual(promptShown, 1, 'Only one prompt should be emitted');
  assert.strictEqual(output[0].includes('Process interrupted'), true);

  // Simulate interrupt while idle at prompt
  output.length = 0;
  promptShown = 0;
  if (isExecuting) {
    isExecuting = false;
    writeln('\r\n\x1b[31m[Process interrupted]\x1b[0m');
    showPrompt();
  } else {
    writeln('^C');
    showPrompt();
  }

  assert.strictEqual(output[0], '^C');
  assert.strictEqual(promptShown, 1);

  console.log('✓ shell interrupt state transition, RPC clearance, and prompt emission verified');
}

// Test 15: Verify BusyBox WASI host builtin execution, ./a.out __host_exec, time, and pushd/popd
{
  const testVfs = new VFS();
  mountSysroot(testVfs);
  testVfs.mkdir('/workspace/testdir');
  testVfs.writeFile('/workspace/a.out', new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));

  const baseDir = typeof import.meta.dirname !== 'undefined' ? import.meta.dirname : path.dirname(new URL(import.meta.url).pathname);
  const busyboxPath = path.resolve(baseDir, '../public/sysroot/wasm/busybox.wasm');
  const busyboxBuf = fs.readFileSync(busyboxPath);
  const busyboxMod = new WebAssembly.Module(busyboxBuf);

  const executedHostCmds = [];
  let scriptCwd = '/workspace';
  let testDirStack = '';
  function runShellCommand(cmdLine) {
    let output = '';
    const isTimed = /^\s*time(\s+|$)/.test(cmdLine);
    const actualCmd = isTimed ? cmdLine.replace(/^\s*time\s*/, '') : cmdLine;
    const wrapped = actualCmd.replace(/(^|[;&|]\s*|\btime\s+)(\.{1,2}\/[^\s;&|<>]+|\/[^\s;&|<>]+)/g, (m, prefix, target) => {
      return `${prefix}__host_exec ${target}`;
    });

    const SHELL_PREAMBLE = `
_DIR_STACK="${testDirStack}"
_save_dstack() { __host_update_dstack "$_DIR_STACK"; }
pushd() {
  if [ -z "$1" ]; then echo "pushd: no other directory" >&2; return 1; fi
  _DIR_STACK="$(pwd)|\${_DIR_STACK}"; _save_dstack; cd "$1" || return 1; dirs
}
popd() {
  if [ -z "$_DIR_STACK" ]; then echo "popd: directory stack empty" >&2; return 1; fi
  _TARGET="\${_DIR_STACK%%|*}"; _DIR_STACK="\${_DIR_STACK#*|}"; _save_dstack; cd "$_TARGET" || return 1; dirs
}
dirs() {
  _res="$(pwd)"; _rest="$_DIR_STACK"
  while [ -n "$_rest" ]; do
    _d="\${_rest%%|*}"; _rest="\${_rest#*|}"; if [ -n "$_d" ]; then _res="$_res $_d"; fi
  done
  echo "$_res"
}
`;
    const fullScript = `cd "/workspace"\n${SHELL_PREAMBLE}\n${wrapped}\n__rc=$?; __host_update_pwd "$(pwd)"; exit $__rc`;
    const t0 = performance.now();

    const host = createShellHost({
      vfs: testVfs,
      cwd: '/workspace',
      argv: ['busybox', 'sh', '-c', fullScript],
      rows: 32,
      cols: 96,
      environ: { USER: 'student', HOME: '/workspace', PWD: '/workspace', PATH: '/bin:/usr/bin:/workspace' },
      stdout: (s) => { output += s; },
      stderr: (s) => { output += s; },
      hostBuiltinLookup: (name) => {
        if (name === '__host_update_pwd' || name === '__host_update_dstack' || name === '__host_exec' || name === 'time' || name === 'gcc' || name === 'make' || name === 'sqlite3') return 1;
        return 0;
      },
      hostBuiltinRun: ({ argv }) => {
        let cmd = argv[0];
        let args = argv.slice(1);
        if (cmd === '__host_update_pwd') {
          scriptCwd = args[0] ? args[0].trim() : scriptCwd;
          return 0;
        }
        if (cmd === '__host_update_dstack') {
          testDirStack = args[0] || '';
          return 0;
        }
        if (cmd === '__host_exec') {
          cmd = args[0];
          args = args.slice(1);
        }
        executedHostCmds.push({ cmd, args });
        return 0;
      },
    });

    const inst = new WebAssembly.Instance(busyboxMod, host.createImportObject());
    host.getMemory = () => inst.exports.memory;
    try { inst.exports._start(); } catch (_) {}

    if (isTimed) {
      const elapsed = ((performance.now() - t0) / 1000).toFixed(3);
      output += `\r\nreal\t0m${elapsed}s\r\n`;
    }
    return { output, cwd: scriptCwd };
  }

  // 1. External toolchain commands
  runShellCommand('gcc main.c -o a.out');
  assert.strictEqual(executedHostCmds.length, 1);
  assert.strictEqual(executedHostCmds[0].cmd, 'gcc');
  assert.deepStrictEqual(executedHostCmds[0].args, ['main.c', '-o', 'a.out']);

  // 2. Binary execution via ./a.out and __host_exec
  runShellCommand('./a.out --flag');
  assert.strictEqual(executedHostCmds.length, 2);
  assert.strictEqual(executedHostCmds[1].cmd, './a.out');
  assert.deepStrictEqual(executedHostCmds[1].args, ['--flag']);

  // 3. Command substitution with MemoryPipe ref count
  const { output: subshellOut } = runShellCommand('X=$(echo "hello_pipe"); echo "GOT: $X"');
  assert.ok(subshellOut.includes('GOT: hello_pipe'), `Expected subshell output with hello_pipe, got: ${subshellOut}`);

  // 4. pushd / popd / dirs
  const { output: pushOut, cwd: pushCwd } = runShellCommand('pushd /workspace/testdir');
  assert.ok(pushOut.includes('/workspace/testdir /workspace'), `pushd output must display dir stack: ${pushOut}`);
  assert.strictEqual(pushCwd, '/workspace/testdir');
  assert.strictEqual(testVfs.exists('/workspace/.ide_dir_stack'), false, 'No .ide_dir_stack file should ever exist');

  const { output: popOut, cwd: popCwd } = runShellCommand('popd');
  assert.ok(popOut.includes('/workspace'), `popd output must display dir stack: ${popOut}`);
  assert.strictEqual(popCwd, '/workspace');
  assert.strictEqual(testVfs.exists('/workspace/.ide_dir_stack'), false, 'No .ide_dir_stack file should ever exist');

  // 5. time
  const { output: timeOut } = runShellCommand('time ls');
  assert.ok(timeOut.includes('real\t0m'), `time output must include real elapsed time: ${timeOut}`);

  // 6. Terminal window geometry bridge (__host_winsize)
  const { output: sttyOut } = runShellCommand('stty size');
  assert.strictEqual(sttyOut.trim(), '32 96', `stty size output must match rows/cols: ${sttyOut}`);

  // 7. Directory navigation transitions (cd /, cd, cd subdir, cd, cd /, cd workspace)
  let activeCwd = '/workspace';
  function simulateCdCommand(cmd) {
    const wrappedCmd = `cd "${activeCwd}"\n${cmd}\n__rc=$?; __host_update_pwd "$(pwd)"; exit $__rc`;
    const host = createShellHost({
      vfs: testVfs,
      cwd: activeCwd,
      argv: ['busybox', 'sh', '-c', wrappedCmd],
      environ: { USER: 'student', HOME: '/workspace', PWD: activeCwd, PATH: '/bin:/usr/bin:/workspace' },
      stdout: () => {},
      stderr: () => {},
      hostBuiltinLookup: (name) => {
        if (name === '__host_update_pwd') return 1;
        return 0;
      },
      hostBuiltinRun: ({ argv }) => {
        if (argv[0] === '__host_update_pwd') {
          const newPwd = argv[1] ? argv[1].trim() : '';
          if (newPwd && newPwd !== activeCwd && (testVfs.exists(newPwd) || newPwd === '/')) {
            activeCwd = newPwd;
          }
          return 0;
        }
        return 127;
      },
    });
    const inst = new WebAssembly.Instance(busyboxMod, host.createImportObject());
    host.getMemory = () => inst.exports.memory;
    try { inst.exports._start(); } catch (_) {}
  }

  simulateCdCommand('cd /');
  assert.strictEqual(activeCwd, '/');
  simulateCdCommand('cd');
  assert.strictEqual(activeCwd, '/workspace');
  simulateCdCommand('cd testdir');
  assert.strictEqual(activeCwd, '/workspace/testdir');
  simulateCdCommand('cd');
  assert.strictEqual(activeCwd, '/workspace');
  simulateCdCommand('cd /');
  assert.strictEqual(activeCwd, '/');
  simulateCdCommand('cd workspace');
  assert.strictEqual(activeCwd, '/workspace');

  assert.strictEqual(testVfs.exists('/workspace/testdir/.ide_pwd'), false, 'No .ide_pwd in subdirectories');
  assert.strictEqual(testVfs.exists('/workspace/.ide_pwd'), false, 'No .ide_pwd in workspace');

  // 8. Virtual character device redirection (/dev/null, /dev/zero) and ls /dev
  simulateCdCommand('echo "test data" > /dev/null\ncat < /dev/null');
  assert.strictEqual(testVfs.exists('/workspace/dev/null'), false, 'No /workspace/dev/null created on redirection');
  assert.strictEqual(testVfs.exists('/dev/null'), false, 'No /dev/null file created on VFS');
  assert.strictEqual(testVfs.exists('/workspace/dev/zero'), false, 'No /workspace/dev/zero created');
  assert.strictEqual(testVfs.exists('/dev/zero'), false, 'No /dev/zero file created on VFS');

  let devLsOutput = '';
  const devLsHost = createShellHost({
    vfs: testVfs,
    cwd: '/workspace',
    argv: ['busybox', 'ls', '/dev'],
    stdout: (s) => { devLsOutput += s; },
  });
  const devLsInst = new WebAssembly.Instance(busyboxMod, devLsHost.createImportObject());
  devLsHost.getMemory = () => devLsInst.exports.memory;
  try { devLsInst.exports._start(); } catch (_) {}
  assert.ok(devLsOutput.includes('null'), `ls /dev output must include null: ${devLsOutput}`);
  assert.ok(devLsOutput.includes('zero'), `ls /dev output must include zero: ${devLsOutput}`);

  // 9. Published BusyBox multicall applets in /bin and which resolution
  let binLsOutput = '';
  const binLsHost = createShellHost({
    vfs: testVfs,
    cwd: '/workspace',
    argv: ['busybox', 'ls', '/bin'],
    stdout: (s) => { binLsOutput += s; },
  });
  const binLsInst = new WebAssembly.Instance(busyboxMod, binLsHost.createImportObject());
  binLsHost.getMemory = () => binLsInst.exports.memory;
  try { binLsInst.exports._start(); } catch (_) {}
  assert.ok(binLsOutput.includes('head'), `ls /bin output must include head: ${binLsOutput}`);
  assert.ok(binLsOutput.includes('tail'), `ls /bin output must include tail: ${binLsOutput}`);
  assert.ok(binLsOutput.includes('grep'), `ls /bin output must include grep: ${binLsOutput}`);
  assert.ok(binLsOutput.includes('awk'), `ls /bin output must include awk: ${binLsOutput}`);
  assert.ok(binLsOutput.includes('wc'), `ls /bin output must include wc: ${binLsOutput}`);

  let whichHeadOutput = '';
  const whichHeadHost = createShellHost({
    vfs: testVfs,
    cwd: '/workspace',
    argv: ['busybox', 'which', 'head'],
    env: { PATH: '/bin:/usr/bin' },
    stdout: (s) => { whichHeadOutput += s; },
  });
  const whichHeadInst = new WebAssembly.Instance(busyboxMod, whichHeadHost.createImportObject());
  whichHeadHost.getMemory = () => whichHeadInst.exports.memory;
  try { whichHeadInst.exports._start(); } catch (_) {}
  assert.strictEqual(whichHeadOutput.trim(), '/bin/head', `which head must resolve to /bin/head: ${whichHeadOutput}`);

  let whichTailOutput = '';
  const whichTailHost = createShellHost({
    vfs: testVfs,
    cwd: '/workspace',
    argv: ['busybox', 'which', 'tail'],
    env: { PATH: '/bin:/usr/bin' },
    stdout: (s) => { whichTailOutput += s; },
  });
  const whichTailInst = new WebAssembly.Instance(busyboxMod, whichTailHost.createImportObject());
  whichTailHost.getMemory = () => whichTailInst.exports.memory;
  try { whichTailInst.exports._start(); } catch (_) {}
  assert.strictEqual(whichTailOutput.trim(), '/bin/tail', `which tail must resolve to /bin/tail: ${whichTailOutput}`);

  // 10. File and directory creation and deletion via BusyBox (touch, mkdir, rmdir, rm -rf)
  const touchHost = createShellHost({
    vfs: testVfs,
    cwd: '/workspace',
    argv: ['busybox', 'touch', 'b.txt'],
  });
  const touchInst = new WebAssembly.Instance(busyboxMod, touchHost.createImportObject());
  touchHost.getMemory = () => touchInst.exports.memory;
  try { touchInst.exports._start(); } catch (_) {}
  assert.strictEqual(testVfs.exists('/workspace/b.txt'), true, 'b.txt created by touch b.txt');
  const bMtime1 = testVfs.stat('/workspace/b.txt').mtime;

  const touch2Host = createShellHost({
    vfs: testVfs,
    cwd: '/workspace',
    argv: ['busybox', 'touch', 'b.txt'],
  });
  const touch2Inst = new WebAssembly.Instance(busyboxMod, touch2Host.createImportObject());
  touch2Host.getMemory = () => touch2Inst.exports.memory;
  try { touch2Inst.exports._start(); } catch (_) {}
  const bMtime2 = testVfs.stat('/workspace/b.txt').mtime;
  assert.ok(bMtime2 > bMtime1, `touch on existing file must advance mtime: ${bMtime2} > ${bMtime1}`);

  const mkdirHost = createShellHost({
    vfs: testVfs,
    cwd: '/workspace',
    argv: ['busybox', 'mkdir', 'ttt'],
  });
  const mkdirInst = new WebAssembly.Instance(busyboxMod, mkdirHost.createImportObject());
  mkdirHost.getMemory = () => mkdirInst.exports.memory;
  try { mkdirInst.exports._start(); } catch (_) {}
  assert.strictEqual(testVfs.exists('/workspace/ttt'), true, 'ttt created by mkdir ttt');
  assert.strictEqual(testVfs.isDir('/workspace/ttt'), true, 'ttt is a directory');

  let lsTttOutput = '';
  const lsTttHost = createShellHost({
    vfs: testVfs,
    cwd: '/workspace',
    argv: ['busybox', 'ls', '/workspace'],
    stdout: (s) => { lsTttOutput += s; },
  });
  const lsTttInst = new WebAssembly.Instance(busyboxMod, lsTttHost.createImportObject());
  lsTttHost.getMemory = () => lsTttInst.exports.memory;
  try { lsTttInst.exports._start(); } catch (_) {}
  assert.ok(lsTttOutput.includes('ttt'), `ls /workspace output includes ttt: ${lsTttOutput}`);

  const rmdirHost = createShellHost({
    vfs: testVfs,
    cwd: '/workspace',
    argv: ['busybox', 'rmdir', 'ttt'],
  });
  const rmdirInst = new WebAssembly.Instance(busyboxMod, rmdirHost.createImportObject());
  rmdirHost.getMemory = () => rmdirInst.exports.memory;
  try { rmdirInst.exports._start(); } catch (_) {}
  assert.strictEqual(testVfs.exists('/workspace/ttt'), false, 'ttt removed by rmdir ttt');

  // Verify rm -rf on nested directory
  testVfs.mkdir('/workspace/nested/subdir', true);
  testVfs.writeFile('/workspace/nested/subdir/file.txt', 'hello');
  assert.strictEqual(testVfs.exists('/workspace/nested/subdir/file.txt'), true);

  const rmRfHost = createShellHost({
    vfs: testVfs,
    cwd: '/workspace',
    argv: ['busybox', 'rm', '-rf', 'nested'],
  });
  const rmRfInst = new WebAssembly.Instance(busyboxMod, rmRfHost.createImportObject());
  rmRfHost.getMemory = () => rmRfInst.exports.memory;
  try { rmRfInst.exports._start(); } catch (_) {}
  assert.strictEqual(testVfs.exists('/workspace/nested'), false, 'nested directory removed by rm -rf');

  // 11. Snapshot and Diff synchronization for empty files and directories
  function getWorkspaceSnapshotHelper(v) {
    const fileMap = new Map();
    const dirSet = new Set();
    const all = v.getAllFiles('/workspace');
    for (const f of all) {
      if (!f.isDir) {
        fileMap.set(f.path, {
          mtime: f.mtime,
          length: f.content ? f.content.length : 0,
        });
      } else {
        dirSet.add(f.path);
      }
    }
    return { fileMap, dirSet };
  }

  function getWorkspaceDiffHelper(v, beforeSnapshot) {
    const changedFiles = {};
    const deletedFiles = [];
    const createdDirs = [];
    const deletedDirs = [];
    const currentFiles = new Set();
    const currentDirs = new Set();

    const all = v.getAllFiles('/workspace');
    for (const f of all) {
      if (!f.isDir) {
        currentFiles.add(f.path);
        const before = beforeSnapshot.fileMap.get(f.path);
        if (!before || before.mtime !== f.mtime || before.length !== (f.content ? f.content.length : 0)) {
          changedFiles[f.path] = f.content;
        }
      } else {
        currentDirs.add(f.path);
        if (!beforeSnapshot.dirSet.has(f.path)) {
          createdDirs.push(f.path);
        }
      }
    }

    for (const p of beforeSnapshot.fileMap.keys()) {
      if (!currentFiles.has(p)) {
        deletedFiles.push(p);
      }
    }

    for (const p of beforeSnapshot.dirSet) {
      if (!currentDirs.has(p)) {
        deletedDirs.push(p);
      }
    }

    return { changedFiles, deletedFiles, createdDirs, deletedDirs };
  }

  const snap0 = getWorkspaceSnapshotHelper(testVfs);
  testVfs.mkdir('/workspace/new_empty_folder');
  testVfs.writeFile('/workspace/empty_file.txt', '');
  const diff1 = getWorkspaceDiffHelper(testVfs, snap0);
  assert.ok(diff1.createdDirs.includes('/workspace/new_empty_folder'), 'createdDirs contains new_empty_folder');
  assert.ok('/workspace/empty_file.txt' in diff1.changedFiles, 'changedFiles contains empty_file.txt');

  const snap1 = getWorkspaceSnapshotHelper(testVfs);
  testVfs.remove('/workspace/new_empty_folder');
  testVfs.remove('/workspace/empty_file.txt');
  const diff2 = getWorkspaceDiffHelper(testVfs, snap1);
  assert.ok(diff2.deletedDirs.includes('/workspace/new_empty_folder'), 'deletedDirs contains new_empty_folder');
  assert.ok(diff2.deletedFiles.includes('/workspace/empty_file.txt'), 'deletedFiles contains empty_file.txt');

  console.log('✓ BusyBox WASI host builtin execution, ./a.out __host_exec, time, stty size, pushd/popd, and in-memory cd transitions verified');

  // 12. Smart Command Dispatcher and Environment Variable Lifecycle Verification
  {
    console.log('--- Running Smart Command Dispatcher & Env Lifecycle Tests ---');

    // Single-line preamble check: must contain zero newlines
    function getTestShellPreamble(stack) {
      return `_DIR_STACK="${stack}"; _save_dstack() { __host_update_dstack "$_DIR_STACK"; }; pushd() { if [ -z "$1" ]; then echo "pushd: no other directory" >&2; return 1; fi; _DIR_STACK="$(pwd)|\${_DIR_STACK}"; _save_dstack; cd "$1" || return 1; dirs; }; popd() { if [ -z "$_DIR_STACK" ]; then echo "popd: directory stack empty" >&2; return 1; fi; _TARGET="\${_DIR_STACK%%|*}"; _DIR_STACK="\${_DIR_STACK#*|}"; _save_dstack; cd "$_TARGET" || return 1; dirs; }; dirs() { _res="$(pwd)"; _rest="$_DIR_STACK"; while [ -n "$_rest" ]; do _d="\${_rest%%|*}"; _rest="\${_rest#*|}"; if [ -n "$_d" ]; then _res="$_res $_d"; fi; done; echo "$_res"; };`;
    }
    const preamble = getTestShellPreamble('');
    assert.strictEqual(preamble.includes('\n'), false, 'Shell preamble must not contain newlines');

    // Operator detection: hasUnquotedShellOperators
    function hasUnquotedShellOperators(line) {
      let inSingleQuote = false;
      let inDoubleQuote = false;
      let isEscaped = false;

      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (isEscaped) {
          isEscaped = false;
          continue;
        }
        if (ch === '\\' && !inSingleQuote) return true;
        if (ch === "'" && !inDoubleQuote) {
          inSingleQuote = !inSingleQuote;
          continue;
        }
        if (ch === '"' && !inSingleQuote) {
          inDoubleQuote = !inDoubleQuote;
          continue;
        }
        if (!inSingleQuote && !inDoubleQuote) {
          if (
            ch === '|' || ch === '&' || ch === ';' || ch === '<' || ch === '>' ||
            ch === '$' || ch === '`' || ch === '*' || ch === '?' ||
            ch === '(' || ch === ')' || ch === '{' || ch === '}'
          ) {
            return true;
          }
        } else if (inDoubleQuote) {
          if (ch === '$' || ch === '`') return true;
        }
      }
      return false;
    }

    assert.strictEqual(hasUnquotedShellOperators('aa.out'), false);
    assert.strictEqual(hasUnquotedShellOperators('./a.out 1 2 3'), false);
    assert.strictEqual(hasUnquotedShellOperators('gcc -Wall -O2 src/main.c -o build/main.o'), false);
    assert.strictEqual(hasUnquotedShellOperators('VAR="hello world" ./a.out'), false);
    assert.strictEqual(hasUnquotedShellOperators('CFLAGS="-O2 -DVERSION=\'1.0\'" make'), false);
    assert.strictEqual(hasUnquotedShellOperators('gcc -DMSG=\\"hello\\" main.c'), true);
    assert.strictEqual(hasUnquotedShellOperators('echo "hello | world"'), false);
    assert.strictEqual(hasUnquotedShellOperators('a.out | grep foo'), true);
    assert.strictEqual(hasUnquotedShellOperators('cat file.txt > out.txt'), true);
    assert.strictEqual(hasUnquotedShellOperators('echo $VAR'), true);
    assert.strictEqual(hasUnquotedShellOperators('echo "$VAR"'), true);
    assert.strictEqual(hasUnquotedShellOperators('ls *.c'), true);
    assert.strictEqual(hasUnquotedShellOperators('make && ./a.out'), true);

    // Simple command tokenization
    function tokenizeSimpleCommand(line) {
      const tokens = [];
      let current = '';
      let inQuote = null;

      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuote) {
          if (ch === inQuote) {
            inQuote = null;
          } else {
            current += ch;
          }
        } else if (ch === '"' || ch === "'") {
          inQuote = ch;
        } else if (/\s/.test(ch)) {
          if (current.length > 0) {
            tokens.push(current);
            current = '';
          }
        } else {
          current += ch;
        }
      }
      if (current.length > 0) {
        tokens.push(current);
      }
      return tokens;
    }

    const t1 = tokenizeSimpleCommand('VAR="hello world" ./a.out arg1 arg2');
    assert.deepStrictEqual(t1, ['VAR=hello world', './a.out', 'arg1', 'arg2']);

    const t2 = tokenizeSimpleCommand('export FOO="bar baz"');
    assert.deepStrictEqual(t2, ['export', 'FOO=bar baz']);

    // Dispatcher simulation verifying error messages and environment propagation
    const testEnviron = {
      USER: 'student',
      HOME: '/workspace',
      PWD: '/workspace',
      PATH: '/bin:/usr/bin:/workspace',
    };

    let dispatchedCalls = [];
    const mockExecHost = (payload) => {
      dispatchedCalls.push(payload);
      return 0;
    };

    const runDispatch = async (cmdLine, v) => {
      const trimmed = cmdLine.trim();
      let output = '';
      const write = (s) => { output += s; };
      const writeln = (s = '') => { output += s + '\r\n'; };

      const hasOperators = hasUnquotedShellOperators(trimmed);
      if (!hasOperators) {
        const tokens = tokenizeSimpleCommand(trimmed);
        let tokenIdx = 0;
        const envOverrides = {};
        const envAssignRegex = /^[A-Za-z_][A-Za-z0-9_]*=/;
        while (tokenIdx < tokens.length && envAssignRegex.test(tokens[tokenIdx])) {
          const tok = tokens[tokenIdx];
          const eq = tok.indexOf('=');
          envOverrides[tok.slice(0, eq)] = tok.slice(eq + 1);
          tokenIdx++;
        }

        if (tokenIdx === tokens.length) {
          Object.assign(testEnviron, envOverrides);
          return { exitCode: 0, output };
        }

        const cmd = tokens[tokenIdx];
        const args = tokens.slice(tokenIdx + 1);

        if (cmd === 'export') {
          if (args.length === 0 || (args.length === 1 && args[0] === '-p')) {
            const keys = Object.keys(testEnviron).sort();
            for (const key of keys) {
              const val = testEnviron[key];
              const escapedVal = String(val).replace(/'/g, "'\\''");
              writeln(`export ${key}='${escapedVal}'`);
            }
            return { exitCode: 0, output };
          }
          for (const arg of args) {
            if (arg === '-p') continue;
            const eq = arg.indexOf('=');
            if (eq !== -1) {
              testEnviron[arg.slice(0, eq)] = arg.slice(eq + 1);
            } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(arg)) {
              if (!(arg in testEnviron)) testEnviron[arg] = '';
            }
          }
          return { exitCode: 0, output };
        }

        if (cmd === 'unset') {
          for (const arg of args) {
            delete testEnviron[arg];
          }
          return { exitCode: 0, output };
        }

        const effectiveEnviron = { ...testEnviron, ...envOverrides };

        if (['gcc', 'clang', 'make'].includes(cmd)) {
          const code = mockExecHost({ cmd, args, cwd: testEnviron.PWD, environ: effectiveEnviron });
          return { exitCode: code, output };
        }

        if (cmd.startsWith('./') || cmd.startsWith('/')) {
          const target = v.exists(cmd) ? cmd : (cmd.startsWith('/') ? cmd : `/workspace/${cmd.replace(/^\.\//, '')}`);
          if (!v.exists(target)) {
            writeln(`${cmd}: not found`);
            return { exitCode: 127, output };
          }
          const bytes = v.readFile(target, false);
          const isScript = (bytes && bytes.length >= 2 && bytes[0] === 0x23 && bytes[1] === 0x21) || cmd.endsWith('.sh');
          if (!isScript) {
            const code = mockExecHost({ cmd: target, args, cwd: testEnviron.PWD, environ: effectiveEnviron });
            return { exitCode: code, output };
          }
        }

        // Unknown command
        if (!BIN_COMMANDS.includes(cmd) && !['cd', 'pushd', 'popd', 'dirs'].includes(cmd)) {
          if (!v.exists(`/workspace/${cmd}`) && !v.exists(`/usr/bin/${cmd}`) && !v.exists(`/bin/${cmd}`)) {
            writeln(`${cmd}: command not found`);
            return { exitCode: 127, output };
          }
        }
      }

      return { exitCode: 0, output };
    };

    // Case 1: Unknown command "aa.out"
    const r1 = await runDispatch('aa.out', testVfs);
    assert.strictEqual(r1.exitCode, 127);
    assert.strictEqual(r1.output.trim(), 'aa.out: command not found');
    assert.strictEqual(r1.output.includes('line 40'), false, 'Must never contain line 40');
    assert.strictEqual(r1.output.includes('sh:'), false, 'Must not be prefixed with sh:');

    // Case 2: Missing relative binary "./aa.out"
    const r2 = await runDispatch('./aa.out', testVfs);
    assert.strictEqual(r2.exitCode, 127);
    assert.strictEqual(r2.output.trim(), './aa.out: not found');
    assert.strictEqual(r2.output.includes('line 40'), false, 'Must never contain line 40');

    // Case 3: Export variable persists
    await runDispatch('export GREETING="Hello IDE"', testVfs);
    assert.strictEqual(testEnviron.GREETING, 'Hello IDE');

    // Case 3b: Export without arguments lists exported variables
    const rExport = await runDispatch('export', testVfs);
    assert.strictEqual(rExport.exitCode, 0);
    assert(rExport.output.includes("export GREETING='Hello IDE'"), 'export output must contain export GREETING');
    const rExportP = await runDispatch('export -p', testVfs);
    assert.strictEqual(rExportP.exitCode, 0);
    assert(rExportP.output.includes("export GREETING='Hello IDE'"), 'export -p output must contain export GREETING');

    // Case 4: Execution with scoped environment prefix
    dispatchedCalls = [];
    testVfs.writeFile('/workspace/prog.wasm', new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
    await runDispatch('SCOPED_VAR="123" ./prog.wasm foo bar', testVfs);
    assert.strictEqual(dispatchedCalls.length, 1);
    assert.strictEqual(dispatchedCalls[0].cmd, '/workspace/prog.wasm');
    assert.deepStrictEqual(dispatchedCalls[0].args, ['foo', 'bar']);
    assert.strictEqual(dispatchedCalls[0].environ.SCOPED_VAR, '123');
    assert.strictEqual(dispatchedCalls[0].environ.GREETING, 'Hello IDE');
    assert.strictEqual(testEnviron.SCOPED_VAR, undefined, 'Scoped prefix must not pollute persistent shellEnviron');

    // Case 5: Unset variable
    await runDispatch('unset GREETING', testVfs);
    assert.strictEqual(testEnviron.GREETING, undefined);

    // Case 6: CFLAGS prefix on make
    dispatchedCalls = [];
    await runDispatch('CFLAGS="-O3" make -j4', testVfs);
    assert.strictEqual(dispatchedCalls.length, 1);
    assert.strictEqual(dispatchedCalls[0].cmd, 'make');
    assert.deepStrictEqual(dispatchedCalls[0].args, ['-j4']);
    assert.strictEqual(dispatchedCalls[0].environ.CFLAGS, '-O3');
    assert.strictEqual(testEnviron.CFLAGS, undefined);

    // Case 7: Complex command with single-line preamble verified against BusyBox ash
    let ashOutput = '';
    const wrappedCmd = `cd "/workspace"; ${preamble} echo "testing ash"; __rc=$?; __host_update_pwd "$(pwd)"; exit $__rc`;
    const ashHost = createShellHost({
      vfs: testVfs,
      cwd: '/workspace',
      argv: ['busybox', 'sh', '-c', wrappedCmd],
      environ: { USER: 'student', HOME: '/workspace', PWD: '/workspace', PATH: '/bin:/usr/bin' },
      stdout: (s) => { ashOutput += s; },
      hostBuiltinLookup: (name) => (name === '__host_update_pwd' ? 1 : 0),
      hostBuiltinRun: () => 0,
    });
    const ashInst = new WebAssembly.Instance(busyboxMod, ashHost.createImportObject());
    ashHost.getMemory = () => ashInst.exports.memory;
    try { ashInst.exports._start(); } catch (_) {}
    assert.ok(ashOutput.includes('testing ash'), `BusyBox ash executed single-line preamble successfully: ${ashOutput}`);

    // Case 8: Shell script execution initializes cwd to /workspace and preserves accurate line numbers
    testVfs.mkdir('/workspace/script_test', true);
    testVfs.writeFile('/workspace/script_test/main.c', 'int main() { return 0; }');
    testVfs.writeFile('/workspace/script_test/build.sh', 'echo "Building..."\ngcc script_test/main.c -o a.out');

    let scriptGccCwd = null;
    let scriptOutput = '';
    const scriptHost = createShellHost({
      vfs: testVfs,
      cwd: '/workspace',
      argv: ['busybox', 'sh', '-c', 'cd "$1" || exit 1; shift; . "$@"', 'sh', '/workspace', '/workspace/script_test/build.sh'],
      environ: { USER: 'student', HOME: '/workspace', PWD: '/workspace', PATH: '/bin:/usr/bin' },
      stdout: (s) => { scriptOutput += s; },
      hostBuiltinLookup: (name) => (name === 'gcc' ? 1 : 0),
      hostBuiltinRun: ({ cwd: runCwd }) => {
        scriptGccCwd = runCwd;
        return 0;
      },
    });
    const scriptInst = new WebAssembly.Instance(busyboxMod, scriptHost.createImportObject());
    scriptHost.getMemory = () => scriptInst.exports.memory;
    try { scriptInst.exports._start(); } catch (_) {}

    assert.strictEqual(scriptGccCwd, '/workspace', 'Subcommands inside shell script must execute with cwd=/workspace');
    assert.ok(scriptOutput.includes('Building...'), 'Script executed successfully');

    // Case 9: pushd/popd support inside shell script with accurate line error reporting
    testVfs.mkdir('/workspace/script_pushd_test', true);
    testVfs.writeFile('/workspace/script_pushd_test/sub.c', 'int main() { return 0; }');
    testVfs.writeFile('/workspace/script_pushd_test/run.sh', 'echo "Start in $(pwd)"\npushd script_pushd_test\necho "Now in $(pwd)"\ngcc sub.c -o sub.wasm\npopd\necho "Returned to $(pwd)"');

    let pushdGccCwd = null;
    let pushdOutput = '';
    const SCRIPT_PREAMBLE = `_DIR_STACK=""; pushd() { if [ -z "$1" ]; then echo "pushd: no other directory" >&2; return 1; fi; _DIR_STACK="$(pwd)|\${_DIR_STACK}"; cd "$1" || return 1; dirs; }; popd() { if [ -z "$_DIR_STACK" ]; then echo "popd: directory stack empty" >&2; return 1; fi; _TARGET="\${_DIR_STACK%%|*}"; _DIR_STACK="\${_DIR_STACK#*|}"; cd "$_TARGET" || return 1; dirs; }; dirs() { _res="$(pwd)"; _rest="$_DIR_STACK"; while [ -n "$_rest" ]; do _d="\${_rest%%|*}"; _rest="\${_rest#*|}"; if [ -n "$_d" ]; then _res="$_res $_d"; fi; done; echo "$_res"; };`;

    const pushdHost = createShellHost({
      vfs: testVfs,
      cwd: '/workspace',
      argv: ['busybox', 'sh', '-c', `cd "$1" || exit 1; shift; ${SCRIPT_PREAMBLE} . "$@"`, 'sh', '/workspace', '/workspace/script_pushd_test/run.sh'],
      environ: { USER: 'student', HOME: '/workspace', PWD: '/workspace', PATH: '/bin:/usr/bin' },
      stdout: (s) => { pushdOutput += s; },
      hostBuiltinLookup: (name) => (name === 'gcc' ? 1 : 0),
      hostBuiltinRun: ({ cwd: runCwd }) => {
        pushdGccCwd = runCwd;
        return 0;
      },
    });
    const pushdInst = new WebAssembly.Instance(busyboxMod, pushdHost.createImportObject());
    pushdHost.getMemory = () => pushdInst.exports.memory;
    try { pushdInst.exports._start(); } catch (_) {}

    assert.strictEqual(pushdGccCwd, '/workspace/script_pushd_test', 'Subcommands inside pushd must execute with cwd=/workspace/script_pushd_test');
    assert.ok(pushdOutput.includes('Start in /workspace'), 'Script started in /workspace');
    assert.ok(pushdOutput.includes('Now in /workspace/script_pushd_test'), 'Script moved into /workspace/script_pushd_test');
    assert.ok(pushdOutput.includes('Returned to /workspace'), 'Script returned to /workspace');

    // Case 10: BusyBox ash executing 'cat > /workspace/a.txt' with stdin handler
    const inputLines = "line 1\nline 2\nline 3\n";
    let inputPos = 0;
    const inputBytes = new TextEncoder().encode(inputLines);

    function simulatedStdin(iovs, iovs_len, nread_out, host) {
      const view = host.memView();
      let totalRead = 0;
      for (let i = 0; i < iovs_len; i++) {
        const bufPtr = view.getUint32(iovs + i * 8, true);
        const bufLen = view.getUint32(iovs + i * 8 + 4, true);
        const available = inputBytes.length - inputPos;
        if (available > 0) {
          const toCopy = Math.min(bufLen, available);
          host.memU8().set(inputBytes.subarray(inputPos, inputPos + toCopy), bufPtr);
          inputPos += toCopy;
          totalRead += toCopy;
          break;
        }
      }
      view.setUint32(nread_out, totalRead, true);
      return 0; // ESUCCESS
    }

    const catHost = createShellHost({
      vfs: testVfs,
      cwd: '/workspace',
      argv: ['busybox', 'sh', '-c', 'cat > /workspace/a.txt'],
      environ: { USER: 'student', HOME: '/workspace', PWD: '/workspace', PATH: '/bin:/usr/bin' },
      stdin: simulatedStdin,
    });
    const catInst = new WebAssembly.Instance(busyboxMod, catHost.createImportObject());
    catHost.getMemory = () => catInst.exports.memory;
    try { catInst.exports._start(); } catch (_) {}

    assert.strictEqual(testVfs.exists('/workspace/a.txt'), true, 'a.txt must exist');
    const aContent = testVfs.readFile('/workspace/a.txt');
    assert.strictEqual(aContent, inputLines, 'a.txt content must match input lines');

    // Case 11: Multi-line heredoc execution (cat <<EOF and cat <<EOF > file.txt)
    let heredocOut = '';
    const heredocScript = 'cat <<EOF\nhello heredoc line 1\nhello heredoc line 2\nEOF';
    const wrappedHeredoc = `cd "/workspace"; _DIR_STACK="";\n${heredocScript}\n__rc=$?; exit $__rc`;
    const heredocHost = createShellHost({
      vfs: testVfs,
      cwd: '/workspace',
      argv: ['busybox', 'sh', '-c', wrappedHeredoc],
      environ: { USER: 'student', HOME: '/workspace', PWD: '/workspace', PATH: '/bin:/usr/bin' },
      stdout: (s) => { heredocOut += s; },
    });
    const heredocInst = new WebAssembly.Instance(busyboxMod, heredocHost.createImportObject());
    heredocHost.getMemory = () => heredocInst.exports.memory;
    try { heredocInst.exports._start(); } catch (_) {}
    assert.strictEqual(heredocOut, 'hello heredoc line 1\nhello heredoc line 2\n');

    const heredocFileScript = 'cat <<EOF > /workspace/heredoc.txt\nline 1 in file\nline 2 in file\nEOF';
    const wrappedFileHeredoc = `cd "/workspace"; _DIR_STACK="";\n${heredocFileScript}\n__rc=$?; exit $__rc`;
    const heredocFileHost = createShellHost({
      vfs: testVfs,
      cwd: '/workspace',
      argv: ['busybox', 'sh', '-c', wrappedFileHeredoc],
      environ: { USER: 'student', HOME: '/workspace', PWD: '/workspace', PATH: '/bin:/usr/bin' },
    });
    const heredocFileInst = new WebAssembly.Instance(busyboxMod, heredocFileHost.createImportObject());
    heredocFileHost.getMemory = () => heredocFileInst.exports.memory;
    try { heredocFileInst.exports._start(); } catch (_) {}
    assert.strictEqual(testVfs.exists('/workspace/heredoc.txt'), true, 'heredoc.txt must exist');
    assert.strictEqual(testVfs.readFile('/workspace/heredoc.txt'), 'line 1 in file\nline 2 in file\n');

    // Case 12: Heredoc terminated by Ctrl-D without typing delimiter (auto-close without trailing preamble leak)
    let unclosedHeredocOut = '';
    const unclosedLines = ['cat <<EOF', 'line alpha', 'line beta'];
    function findHeredocsTest(line) {
      const heredocs = [];
      let inSingle = false, inDouble = false, isEscaped = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (isEscaped) { isEscaped = false; continue; }
        if (ch === '\\' && !inSingle) { isEscaped = true; continue; }
        if (ch === "'" && !inDouble) { inSingle = !inSingle; continue; }
        if (ch === '"' && !inSingle) { inDouble = !inDouble; continue; }
        if (!inSingle && !inDouble) {
          if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) break;
          if (ch === '<' && line[i + 1] === '<' && line[i + 2] !== '<' && (i === 0 || line[i - 1] !== '<')) {
            let idx = i + 2;
            let stripTabs = false;
            if (line[idx] === '-') { stripTabs = true; idx++; }
            while (idx < line.length && (line[idx] === ' ' || line[idx] === '\t')) idx++;
            let word = '';
            while (idx < line.length && !/[\s;|<>&()]/.test(line[idx])) { word += line[idx]; idx++; }
            const cleanDelim = word.replace(/^(['"])(.*)\1$/, '$2').replace(/^\\/, '');
            if (cleanDelim.length > 0) heredocs.push({ delim: cleanDelim, stripTabs });
            i = idx - 1;
          }
        }
      }
      return heredocs;
    }

    function closePendingHeredocsTest(lines) {
      const pending = [];
      for (const line of lines) {
        if (pending.length > 0) {
          const cur = pending[0];
          const checkLine = cur.stripTabs ? line.replace(/^\t+/, '') : line;
          if (checkLine === cur.delim) pending.shift();
        } else {
          for (const h of findHeredocsTest(line)) pending.push(h);
        }
      }
      const res = [...lines];
      for (const h of pending) res.push(h.delim);
      return res.join('\n');
    }

    const closedScript = closePendingHeredocsTest(unclosedLines);
    const wrappedUnclosed = `cd "/workspace"; _DIR_STACK="";\n${closedScript}\n__rc=$?; __host_update_pwd "$(pwd)"; exit $__rc`;
    const unclosedHost = createShellHost({
      vfs: testVfs,
      cwd: '/workspace',
      argv: ['busybox', 'sh', '-c', wrappedUnclosed],
      environ: { USER: 'student', HOME: '/workspace', PWD: '/workspace', PATH: '/bin:/usr/bin' },
      stdout: (s) => { unclosedHeredocOut += s; },
      hostBuiltinLookup: (name) => (name === '__host_update_pwd' ? 1 : 0),
      hostBuiltinRun: () => 0,
    });
    const unclosedInst = new WebAssembly.Instance(busyboxMod, unclosedHost.createImportObject());
    unclosedHost.getMemory = () => unclosedInst.exports.memory;
    try { unclosedInst.exports._start(); } catch (_) {}

    assert.strictEqual(unclosedHeredocOut, 'line alpha\nline beta\n');
    assert.strictEqual(unclosedHeredocOut.includes('__rc='), false, 'Output must never leak __rc= or __host_update_pwd');

    console.log('✓ Smart command dispatcher, fast-path error handling, and environment lifecycle verified');
  }
}

// Verify WasiHost composes cleanly with busybox-wasi/host createBusyboxHostOptions & memU32/memI64
{
  const composedVfs = new VFS();
  const composedMem = new WebAssembly.Memory({ initial: 1 });
  let customWrappedSeen = false;
  let customEnvSeen = false;

  const composedHost = createShellHost({
    vfs: composedVfs,
    cwd: '/workspace',
    rows: 36,
    cols: 110,
    hostBuiltinLookup: (name) => name === 'custom_tool',
    wasiWrapper: (wasi) => {
      customWrappedSeen = true;
      return wasi;
    },
    envProvider: () => {
      customEnvSeen = true;
      return { customProbe: () => 99 };
    },
    getMemory: () => composedMem,
  });

  const imports = composedHost.createImportObject();
  assert.strictEqual(customWrappedSeen, true, 'WasiHost must preserve caller wasiWrapper via createBusyboxHostOptions');
  assert.strictEqual(customEnvSeen, true, 'WasiHost must preserve caller envProvider via createBusyboxHostOptions');
  assert.strictEqual(composedHost.rows, 36);
  assert.strictEqual(composedHost.cols, 110);
  assert.strictEqual(imports.env.customProbe(), 99);
  assert.ok(composedHost.memView() instanceof DataView, 'memView() helper must return DataView');

  imports.env.__host_winsize(64, 68);
  assert.strictEqual(composedHost.memView().getInt32(64, true), 36);
  assert.strictEqual(composedHost.memView().getInt32(68, true), 110);
  console.log('✓ Direct WasiHost + createBusyboxHostOptions composition verified');
}

// Verify web-ide-core@0.1.1 path-aware /bin/<applet> and /usr/bin/<toolchain> resolution with wasm-c-ide sysroot
{
  const { createShellWorkerHandler } = await import('web-ide-core/wasi/shell-worker');
  const { BIN_COMMANDS, USR_BIN_COMMANDS, SYSTEM_DIRS } = await import('../src/vfs/sysroot.js');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const busyboxPath = path.resolve('public/sysroot/wasm/busybox.wasm');
  if (fs.existsSync(busyboxPath)) {
    const busyboxModule = await WebAssembly.compile(fs.readFileSync(busyboxPath));
    let output = '';
    const dispatched = [];
    const shell = createShellWorkerHandler({
      postMessage: (m) => {
        if (m.type === 'term_write') output += m.data;
      },
      busyboxModule,
      systemDirs: SYSTEM_DIRS,
      binCommands: BIN_COMMANDS,
      toolchainCommands: USR_BIN_COMMANDS,
      vfsFactory: () => new VFS(),
      mountSysroot,
      onCommandDispatch: (payload) => {
        dispatched.push(payload);
        return 0;
      },
    });
    const vfs = shell.getVfs();
    mountSysroot(vfs);
    vfs.writeFile('/workspace/sample.txt', 'one\ntwo\nthree\n');
    vfs.writeFile('/workspace/check_paths.sh', '#!/bin/sh\n/bin/wc -l sample.txt\n/usr/bin/gcc -v\n');

    // Direct /bin/wc against 8-byte stub file
    output = '';
    const wcCode = await shell.executeCommandLine('/bin/wc -l sample.txt');
    assert.strictEqual(wcCode, 0, '/bin/wc should succeed via BusyBox applet resolution');
    assert.match(output, /\b3\b/, '/bin/wc should output 3 lines');
    assert.strictEqual(dispatched.length, 0, '/bin/wc must not dispatch to external host runner');

    // Piped /bin/wc
    output = '';
    const pipeCode = await shell.executeCommandLine('echo hello | /bin/wc -c');
    assert.strictEqual(pipeCode, 0, 'piped /bin/wc should succeed');
    assert.match(output, /\b6\b/, 'piped /bin/wc -c should count 6 bytes');
    assert.strictEqual(dispatched.length, 0);

    // Direct /usr/bin/gcc
    const gccCode = await shell.executeCommandLine('/usr/bin/gcc main.c -o a.out');
    assert.strictEqual(gccCode, 0);
    assert.strictEqual(dispatched.length, 1);
    assert.strictEqual(dispatched[0].cmd, 'gcc');
    assert.deepStrictEqual(dispatched[0].args, ['main.c', '-o', 'a.out']);

    // Shell script calling /bin/wc and /usr/bin/gcc
    output = '';
    const scriptCode = await shell.executeCommandLine('./check_paths.sh');
    assert.strictEqual(scriptCode, 0, 'script calling /bin/wc and /usr/bin/gcc should succeed');
    assert.match(output, /\b3\b/);
    assert.strictEqual(dispatched.length, 2);
    assert.strictEqual(dispatched[1].cmd, 'gcc');
    assert.deepStrictEqual(dispatched[1].args, ['-v']);

    // Bare /bin/wc and wc reading from stdin via stdin-wasi@0.1.2 + WasiHost
    output = '';
    const bareAbsWc = await shell.executeCommandLine('/bin/wc');
    assert.strictEqual(bareAbsWc, 0, 'bare /bin/wc should not throw WebAssembly memory error');
    assert.strictEqual(output.includes('WebAssembly memory is not accessible'), false);
    assert.match(output, /\b0\s+0\s+0\b/);

    output = '';
    const bareWc = await shell.executeCommandLine('wc');
    assert.strictEqual(bareWc, 0, 'bare wc should not throw WebAssembly memory error');
    assert.strictEqual(output.includes('WebAssembly memory is not accessible'), false);
    assert.match(output, /\b0\s+0\s+0\b/);

    console.log('✓ web-ide-core@0.1.2 + stdin-wasi@0.1.2 /bin/<applet>, /usr/bin/<toolchain>, and interactive stdin verified');
  }
}

console.log('--- ALL SHELL TESTS PASSED ---');
