const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

initializeApp();

const db = getFirestore();
const REGION = 'asia-south1';

const PLANS = {
  1: { amount: 500, dailyTasks: 2, taskRate: 25 },
  2: { amount: 1000, dailyTasks: 4, taskRate: 25 },
  3: { amount: 2000, dailyTasks: 4, taskRate: 50 },
  4: { amount: 3000, dailyTasks: 4, taskRate: 75 },
  5: { amount: 4000, dailyTasks: 4, taskRate: 100 },
  6: { amount: 5000, dailyTasks: 4, taskRate: 125 },
};

function dhakaDayKey(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

exports.takeVipTask = onCall(
  { region: REGION, enforceAppCheck: false },
  async (request) => {

    if (!request.auth) {
      throw new HttpsError('unauthenticated', 'আগে Login করুন।');
    }

    const uid = request.auth.uid;
    const membershipId = String(request.data?.membershipId || '');
    const taskNumber = Number(request.data?.taskNumber);

    if (
      !membershipId ||
      membershipId.includes('/') ||
      !Number.isInteger(taskNumber) ||
      taskNumber < 1 ||
      taskNumber > 4
    ) {
      throw new HttpsError('invalid-argument', 'VIP Task-এর তথ্য সঠিক নয়।');
    }

    const now = new Date();
    const dayKey = dhakaDayKey(now);

    const membershipRef = db.collection('vipMemberships').doc(membershipId);
    const userRef = db.collection('users').doc(uid);

    const claimId = `${membershipId}__${dayKey}__${taskNumber}`;
    const claimRef = db.collection('vipTaskClaims').doc(claimId);

    try {
      const result = await db.runTransaction(async (tx) => {

        const [membershipSnap, userSnap, claimSnap] =
          await Promise.all([
            tx.get(membershipRef),
            tx.get(userRef),
            tx.get(claimRef),
          ]);

        if (!membershipSnap.exists) {
          throw new HttpsError('not-found', 'VIP Membership পাওয়া যায়নি।');
        }

        if (!userSnap.exists) {
          throw new HttpsError('not-found', 'Member profile পাওয়া যায়নি।');
        }

        if (claimSnap.exists) {
          throw new HttpsError(
            'already-exists',
            'এই Task আজ নেওয়া হয়ে গেছে।'
          );
        }

        const membership = membershipSnap.data();

        if (membership.uid !== uid) {
          throw new HttpsError(
            'permission-denied',
            'এই VIP আপনার নয়।'
          );
        }

        if (membership.status !== 'active') {
          throw new HttpsError(
            'failed-precondition',
            'এই VIP চালু নেই।'
          );
        }

        const plan = PLANS[Number(membership.planIndex)];

        if (
          !plan ||
          Number(membership.amount) !== plan.amount ||
          Number(membership.dailyTasks) !== plan.dailyTasks ||
          Number(membership.taskRate) !== plan.taskRate
        ) {
          throw new HttpsError(
            'failed-precondition',
            'VIP Plan-এর তথ্য মিলছে না।'
          );
        }

        if (taskNumber > plan.dailyTasks) {
          throw new HttpsError(
            'invalid-argument',
            'এই VIP-তে এতগুলো Task নেই।'
          );
        }

        const expiresAt = membership.expiresAt;

        if (
          !expiresAt ||
          typeof expiresAt.toMillis !== 'function' ||
          expiresAt.toMillis() <= now.getTime()
        ) {
          throw new HttpsError(
            'failed-precondition',
            'এই VIP-এর ৩০ দিনের মেয়াদ শেষ হয়েছে।'
          );
        }

        const user = userSnap.data();
        const balance = Number(user.balance || 0);

        if (!Number.isFinite(balance) || balance < 0) {
          throw new HttpsError(
            'failed-precondition',
            'Wallet Balance সঠিক নয়।'
          );
        }

        const newBalance =
          Math.round((balance + plan.taskRate) * 100) / 100;

        tx.update(userRef, {
          balance: newBalance
        });

        tx.create(claimRef, {
          uid: uid,
          membershipId: membershipId,
          planIndex: Number(membership.planIndex),
          planName: membership.planName || `VIP ${membership.planIndex}`,
          dayKey: dayKey,
          taskNumber: taskNumber,
          reward: plan.taskRate,
          status: 'completed',
          createdAt: FieldValue.serverTimestamp()
        });

        return {
          reward: plan.taskRate,
          balance: newBalance,
          dayKey: dayKey,
          taskNumber: taskNumber
        };
      });

      return result;

    } catch (error) {

      if (error instanceof HttpsError) {
        throw error;
      }

      console.error('takeVipTask failed', error);

      throw new HttpsError(
        'internal',
        'Task সম্পন্ন করা যায়নি। কিছুক্ষণ পর আবার চেষ্টা করুন।'
      );
    }
  }
);
