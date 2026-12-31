// Lists the Cloud Functions whose newest version is not the one serving, one name per line.
//
// Why: when a function's new version fails to start (usually the region CPU quota during a large
// deploy), Google keeps serving the previous version, but the Firebase CLI has already recorded the
// new source hash. The next `firebase deploy` therefore reports that function as "Skipped (No
// changes detected)" and exits 0. On 31 Dec 2026 that left 89 of 169 functions on old code behind a
// green run. Only Cloud Run knows which version is really serving, so ask it.
//
// Exit 0 with no output = everything is serving its newest version. Any failure to read the state
// exits non-zero: an unverified deploy must not pass as a verified one.
import fs from 'node:fs';
import path from 'node:path';
import {execSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';

const PROJECT = 'accaza-sartoga', REGION = 'asia-southeast1';

export function exportedFunctionNames(source) {
  return [...new Set([...source.matchAll(/^exports\.(\w+)\s*=/gm)].map((match) => match[1]))];
}

// A Cloud Run service carries the lower-cased function name.
export function findStragglers(functionNames, services) {
  const byName = new Map(services.map((service) => [String(service.name || '').split('/').pop(), service]));
  return functionNames.filter((name) => {
    const service = byName.get(name.toLowerCase());
    return !service || !service.latestCreatedRevision || service.latestCreatedRevision !== service.latestReadyRevision;
  });
}

async function accessToken() {
  if (process.env.GOOGLE_ACCESS_TOKEN) return process.env.GOOGLE_ACCESS_TOKEN;
  if (!process.env.FIREBASE_TOKEN) throw new Error('FIREBASE_TOKEN is not set.');
  // The same exchange the Firebase CLI performs for FIREBASE_TOKEN.
  const cli = path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'firebase-tools', 'lib', 'auth.js');
  const tokens = await createRequire(import.meta.url)(cli).getAccessToken(process.env.FIREBASE_TOKEN, []);
  if (!tokens || !tokens.access_token) throw new Error('The Firebase CLI returned no access token.');
  return tokens.access_token;
}

// A brief API error must not turn a good deploy red, so only repeated failure counts.
async function readPage(url, token) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, {headers: {authorization: `Bearer ${token}`}, signal: AbortSignal.timeout(30000)});
      if (!response.ok) throw new Error(`Cloud Run services list returned HTTP ${response.status}.`);
      return await response.json();
    } catch (error) {
      if (attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
    }
  }
}

async function listServices(token) {
  const services = [];
  let pageToken = '';
  do {
    const url = `https://run.googleapis.com/v2/projects/${PROJECT}/locations/${REGION}/services?pageSize=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const page = await readPage(url, token);
    services.push(...(page.services || []));
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  return services;
}

async function main() {
  const names = exportedFunctionNames(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'functions', 'index.js'), 'utf8'));
  if (!names.length) throw new Error('No exported functions found in functions/index.js.');
  const services = await listServices(await accessToken());
  const stragglers = findStragglers(names, services);
  console.error(`${names.length - stragglers.length} of ${names.length} functions are serving their newest version.`);
  if (stragglers.length) console.log(stragglers.join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(`Could not verify the deployed functions: ${error.message}`); process.exitCode = 1; });
}
