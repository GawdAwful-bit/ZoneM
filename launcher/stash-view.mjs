import { lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { withStashViews } from '../client/stash-view.mjs';
import { PLAYTEST } from '../src/world.mjs';

const scripts = ['projection','menu','view']
  .map(name => `client/gamedata/scripts/zonem_stash_${name}.script`);
export const stashViewPayloadFiles = Object.freeze(['launcher/stash-view.mjs','client/stash-view.mjs',...scripts]);
const marker = Buffer.from('ZM_STASH_USE_1\n');
const entry = path => lstatSync(path,{throwIfNoEntry:false});

function directory(path) {
  if (!entry(path)?.isDirectory() || realpathSync(path) !== path)
    throw Error('Unexpected private stash staging directory');
  return path;
}

export function stagePrivateStashView(game, payload, config, { disposable, take = false } = {}) {
  if (disposable !== true || config?.build !== PLAYTEST || config.secure !== true ||
    !/^[a-f0-9]{64}$/.test(config.token ?? ''))
    throw Error('Stash Use requires a disposable authenticated TLS playtest');
  const root = directory(resolve(game));
  const target = directory(join(directory(join(root,'gamedata')),'scripts'));
  const mailbox = directory(join(directory(join(root,'appdata')),'zonem'));
  const files = scripts.map(source => [join(target,basename(source)),readFileSync(join(payload,source))]);
  files.push([join(mailbox,'stash-view.flag'),marker]);
  if (files.some(([file]) => entry(file))) throw Error('Private stash staging would replace an existing file');

  const staged = [];
  function close() {
    if (!staged.length) return;
    directory(root);
    directory(target);
    directory(mailbox);
    for (const [path,bytes] of staged.splice(0).reverse()) {
      if (entry(path)?.isFile() && readFileSync(path).equals(bytes)) unlinkSync(path);
    }
  }
  try {
    const stash = withStashViews(undefined,{interaction:true,take});
    for (const [path,bytes] of files) {
      writeFileSync(path,bytes,{flag:'wx'});
      staged.push([path,bytes]);
    }
    return {stash,close};
  } catch (error) {
    close();
    throw error;
  }
}
