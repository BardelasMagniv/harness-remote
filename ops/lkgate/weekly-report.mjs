import { api, boardCookie } from './paperclip-data.mjs';
import { createCompanyVisibility, meetingPeriod } from './company-visibility.mjs';

const [, , from, through] = process.argv;
const since = Number(from), until = Number(through);
if (!meetingPeriod(since, until)) {
  console.error('Usage: weekly-report.mjs <since-epoch-ms> <until-epoch-ms> (up to 7 days)');
  process.exitCode = 2;
} else {
  try {
    const cookie = await boardCookie();
    if (!cookie) throw new Error('Paperclip board credential unavailable');
    console.log(JSON.stringify(await createCompanyVisibility(api).weekly(cookie, since, until)));
  } catch {
    console.error('Company meeting evidence unavailable');
    process.exitCode = 1;
  }
}
