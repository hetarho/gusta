const { readdirSync, readFileSync } = require('node:fs')
const { gzipSync } = require('node:zlib')
const { createHash, randomBytes } = require('node:crypto')
const path = require('node:path')

// Only the portable runtime shipped inside this VSIX. Build once per extension
// host. Never package the user's workspace, global config, CLI or credentials.
const bundles = new Map()
function bundle(cli) {
  if (bundles.has(cli)) return bundles.get(cli)
  const root = path.resolve(cli, '../..')
  const files = []
  const add = name => files.push([name, readFileSync(path.join(root, name)).toString('base64')])
  function walk(dir) {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const name = dir + '/' + entry.name
      if (name === 'bin/native') continue
      if (entry.isDirectory()) walk(name)
      else if (entry.isFile()) add(name)
    }
  }
  for (const dir of ['bin', 'skills', 'src']) walk(dir)
  add('package.json')
  add('CHANGELOG.md')
  const bytes = gzipSync(JSON.stringify(files))
  const digest = createHash('sha256').update(bytes).digest('hex')
  const value = { bytes, digest }
  bundles.set(cli, value)
  return value
}

// This constant runs in the remote shell as a single Node argument. Only
// randomly generated hex, a digest and fixed command tokens are substituted.
// No directory or material supplied by the workspace enters the shell.
const bootstrap = `
(async()=>{
const fs=require('node:fs'), p=require('node:path'), os=require('node:os');
const hash='DIGEST', nonce='NONCE', args='COMMAND'.split(' ');
const home=p.join(os.homedir(),'.cache','gusta','vscode');
const dir=p.join(home,hash), entry=p.join(dir,'bin','gusta.mjs');
if(Number(process.versions.node.split('.')[0])<20)throw Error('GUSTA needs Node.js 20+');
if(fs.existsSync(entry)===false){
  const temp=fs.mkdtempSync(p.join(os.tmpdir(),'gusta-'+nonce+'-'));
  try{
    const frame=Buffer.from(JSON.stringify({type:'stage',nonce,dir:temp})).toString('base64url');
    console.log('GUSTA'+'1_'+frame);
    const file=p.join(temp,'runtime.gz');
    let data;
    for(let i=0;i<300;i++){
      try{if(fs.statSync(file).size===LENGTH){data=fs.readFileSync(file);break}}catch{}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    const verified=data&&require('node:crypto').createHash('sha256').update(data).digest('hex')===hash;
    if(verified===false||data===undefined)throw Error('GUSTA transfer failed');
    fs.mkdirSync(home,{recursive:true,mode:448});
    const stage=fs.mkdtempSync(p.join(home,'install-'));
    try{
      for(const [name,body] of JSON.parse(require('node:zlib').gunzipSync(data).toString())){
        const target=p.join(stage,name);
        fs.mkdirSync(p.dirname(target),{recursive:true});
        fs.writeFileSync(target,Buffer.from(body,'base64'),{flag:'wx',mode:name.startsWith('bin/')?448:384});
      }
      try{fs.renameSync(stage,dir)}catch(error){if(fs.existsSync(entry)===false)throw error}
    }finally{fs.rmSync(stage,{recursive:true,force:true})}
  }finally{fs.rmSync(temp,{recursive:true,force:true})}
}
process.env.GUSTA_VSCODE='1';
process.argv=[process.execPath,entry,...args];
process.execArgv=[];
await import(require('node:url').pathToFileURL(entry).href);
})().catch(error=>{console.error(error.message);process.exitCode=1})
`.replace(/\s+/g, ' ').trim()

const allowed = new Set(['chat --stdio', 'tui', 'tui --chat', 'config --global', 'check', 'install --dry-run', 'install'])
function launcher(vscode, uri, cli, command) {
  if (!allowed.has(command)) throw new Error('Unknown GUSTA action')
  const nonce = randomBytes(16).toString('hex')
  const { bytes, digest } = bundle(cli)
  const source = bootstrap.replace('DIGEST', digest).replace('NONCE', nonce).replace('LENGTH', String(bytes.length)).replace('COMMAND', command)
  if (/["$`\\!\r\n]/.test(source) || source.length > 3800) throw new Error('Unsafe bootstrap')
  let pending = true
  return {
    command: 'node -e "' + source + '"',
    async stage(event) {
      if (!pending || event?.type !== 'stage' || event.nonce !== nonce || !vscode.workspace.isTrusted ||
          uri.scheme !== 'vscode-remote' || typeof event.dir !== 'string') throw new Error('Invalid transfer request')
      const folder = event.dir.replaceAll('\\', '/')
      if (!/^(?:[a-z]:)?\//i.test(folder) || folder.split('/').some(part => part === '..' || part === '.') ||
          /[\x00-\x1f]/.test(folder) || !new RegExp('/gusta-' + nonce + '-[A-Za-z0-9]{6}$').test(folder)) throw new Error('Invalid staging directory')
      pending = false
      const remotePath = (folder.startsWith('/') ? folder : '/' + folder) + '/runtime.gz'
      await vscode.workspace.fs.writeFile(uri.with({ path: remotePath, query: '', fragment: '' }), bytes)
    },
  }
}

module.exports = { launcher }
