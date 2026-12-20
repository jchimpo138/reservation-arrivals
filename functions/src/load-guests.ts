// Run on your own computer to add the made-up customers and their reservations to a project's demo
// user database. It only adds what is missing, so it never changes what is there or erases a
// flight. Nothing is written without --write. See "Loading the guests" in docs/setup.md.
import { parseArgs } from 'node:util';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { fakeGuests } from './fake-guests';

/**
 * Which emulator to use, if any. A demo- project only ever uses the emulator; a real project is
 * refused while the emulator is in use, so local testing can never reach production by mistake.
 */
export function emulatorFor(project: string, emulatorHost: string | undefined): string | undefined {
  if (project.startsWith('demo-')) return emulatorHost || '127.0.0.1:8280';
  if (emulatorHost) {
    throw new Error(
      `FIRESTORE_EMULATOR_HOST is set, so the real project ${project} is refused. ` +
        'Clear it to write to production.',
    );
  }
  return undefined;
}

async function main() {
  const { project, write } = parseArgs({
    options: { project: { type: 'string' }, write: { type: 'boolean', default: false } },
  }).values;
  if (!project) throw new Error('--project <id> is required.');
  const emulator = emulatorFor(project, process.env['FIRESTORE_EMULATOR_HOST']);
  console.log(`Project: ${project} (${emulator ? `emulator ${emulator}` : 'PRODUCTION'})`);
  if (emulator) process.env['FIRESTORE_EMULATOR_HOST'] = emulator;
  initializeApp({ projectId: project });

  const db = getFirestore();
  const batch = db.batch(); // All of them or none.
  for (const [collection, records] of Object.entries(fakeGuests())) {
    const refs = records.map(({ id }) => db.collection(collection).doc(id));
    const found = await db.getAll(...refs);
    const missing = records.filter((_, i) => !found[i].exists);
    for (const { id, data } of missing) batch.create(db.collection(collection).doc(id), data);
    console.log(
      `${collection}: ${missing.length} to add, ` +
        `${records.length - missing.length} already there and left as they are`,
    );
  }
  if (!write) {
    console.log('Dry run: nothing was written. Add --write to add them.');
    return;
  }
  await batch.commit();
  console.log('Added.');
}

if (require.main === module) {
  main().catch((error: Error) => {
    console.error(`Nothing was added: ${error.message}`);
    process.exitCode = 1;
  });
}
