// Applies the bot profile from texts.json through the Bot API: name, short description, description, commands, menu button.
//
//   node tools/telegram-bot/apply.mjs               DRY RUN (default): offline, needs no token; checks the limits, prints the calls
//   node tools/telegram-bot/apply.mjs --botfather   offline: prints the texts to paste into BotFather for what the Bot API cannot set
//   node tools/telegram-bot/apply.mjs --send        SENDS to Telegram (needs the token). Only with the owner's explicit yes.
//
// Everything is read from texts.json by field; no text is written here.
import { relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apiBase, DEFAULT_ASSETS_DIR, loadBotToken, miniAppUrl, NO_TOKEN_HELP, repoRoot, textsPath } from './config.mjs';
import { createApi, TelegramError } from './telegram.mjs';
import { loadTexts, validateTexts } from './texts.mjs';

/** The calls, in order, each with the read that checks it afterwards. */
export function buildCalls(texts, url) {
  const menu = { type: 'web_app', text: texts.menuButtonText, web_app: { url } };
  return [
    { method: 'setMyName', params: { name: texts.name }, field: 'name', verify: { method: 'getMyName', pick: (r) => r.name, expect: texts.name } },
    { method: 'setMyShortDescription', params: { short_description: texts.shortDescription }, field: 'shortDescription', verify: { method: 'getMyShortDescription', pick: (r) => r.short_description, expect: texts.shortDescription } },
    { method: 'setMyDescription', params: { description: texts.description }, field: 'description', verify: { method: 'getMyDescription', pick: (r) => r.description, expect: texts.description } },
    { method: 'setMyCommands', params: { commands: texts.commands }, field: 'commands', verify: { method: 'getMyCommands', pick: (r) => JSON.stringify(r.map((c) => [c.command, c.description])), expect: JSON.stringify(texts.commands.map((c) => [c.command, c.description])) } },
    { method: 'setChatMenuButton', params: { menu_button: menu }, field: 'menuButtonText', verify: { method: 'getChatMenuButton', pick: (r) => JSON.stringify([r.type, r.text, r.web_app?.url]), expect: JSON.stringify([menu.type, menu.text, menu.web_app.url]) } },
  ];
}

/** Text to paste into BotFather, for everything that is BotFather-only (and the same fields by hand as a fallback). */
export function botfatherSheet(texts, url, assetsDir) {
  const out = [];
  const section = (title, ...lines) => out.push(`=== ${title}`, ...lines, '');
  section('/setuserpic  (profile photo)', `file: ${assetsDir}/bot-profile.png`);
  section('Edit Description Picture  (/mybots > the bot > Edit Bot)', `file: ${assetsDir}/description-picture.png`);
  section('/newapp  step "title"  [miniApp.title]', texts.miniApp.title);
  section('/newapp  step "description"  [miniApp.description]', texts.miniApp.description);
  section('/newapp  step "photo", only if BotFather asks again', `file: ${assetsDir}/miniapp-photo.png`);
  section('/newapp  step "demo GIF"', '/empty');
  section('/newapp  step "Web App URL"', url);
  section('/newapp  step "short name"  [miniApp.shortName]', texts.miniApp.shortName);
  section('Bot Settings > Menu Button  (same as the script does through the API)', `title  [menuButtonText]: ${texts.menuButtonText}`, `URL: ${url}`);
  out.push('--- by hand instead of the Bot API (the script `--send` does all of these) ---', '');
  section('/setname  [name]', texts.name);
  section('/setabouttext  [shortDescription]', texts.shortDescription);
  section('/setdescription  [description]', texts.description);
  section('/setcommands  [commands]', ...texts.commands.map((c) => `${c.command} - ${c.description}`));
  return out.join('\n');
}

function printCheck(texts, check) {
  for (const [k, v] of Object.entries(check.counts)) console.log(`  ${k.padEnd(20)} ${v}`);
  for (const w of check.warnings) console.log(`  warning: ${w}`);
  for (const e of check.errors) console.log(`  ERROR: ${e}`);
}

async function send(texts, url) {
  const found = loadBotToken();
  if (!found) { console.error(NO_TOKEN_HELP); return 1; }
  console.log(`token from ${found.source}`);
  const api = createApi({ token: found.token, base: apiBase() });
  const me = await api.call('getMe');
  console.log(`bot @${me.username} (id ${me.id})`);
  let failed = 0;
  for (const c of buildCalls(texts, url)) {
    try {
      await api.call(c.method, c.params);
      const got = c.verify.pick(await api.call(c.verify.method));
      const same = got === c.verify.expect;
      if (!same) failed++;
      console.log(`${same ? 'ok     ' : 'DIFFERS'} ${c.method}  [${c.field}]`);
    } catch (e) {
      failed++;
      console.log(`FAILED  ${c.method}  [${c.field}]: ${e instanceof TelegramError ? e.message + (e.retryAfter ? ` (retry after ${e.retryAfter} s)` : '') : e.message}`);
    }
  }
  console.log(failed ? `${failed} call(s) did not go through` : 'all applied and read back equal');
  return failed ? 1 : 0;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const path = textsPath();
  const rel = relative(repoRoot, path).replaceAll('\\', '/');
  const texts = loadTexts(path);
  const url = miniAppUrl();
  const sending = args.has('--send');

  // The first line says whether anything leaves this machine.
  console.log(sending ? 'SENDING TO TELEGRAM: this changes the live bot.' : 'DRY RUN: offline, nothing is sent to Telegram, no token is read.');
  console.log(`texts: ${rel}   Mini App URL: ${url}`);
  const check = validateTexts(texts);
  printCheck(texts, check);
  if (check.errors.length) { console.log('texts.json breaks a limit: nothing applied.'); return 1; }

  if (args.has('--botfather')) {
    console.log('\n' + botfatherSheet(texts, url, relative(repoRoot, DEFAULT_ASSETS_DIR).replaceAll('\\', '/')));
    return 0;
  }
  if (sending) return send(texts, url);

  console.log('\nCalls --send would make, in this order (each is read back after it):');
  for (const c of buildCalls(texts, url)) console.log(`  ${c.method}  [${c.field}]\n    ${JSON.stringify(c.params)}`);
  console.log('\nTexts are fine. To really apply them, run with --send (owner\'s go required).');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
