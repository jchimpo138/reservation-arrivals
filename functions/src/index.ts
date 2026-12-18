import { setGlobalOptions } from 'firebase-functions/v2';

// At most 5 copies of each function run at once, which keeps the bill bounded.
setGlobalOptions({ region: 'us-central1', maxInstances: 5 });

// The functions (redeemInvitation, submitFlight, requestNewLink) are added in later milestones.
