// api/_intake.js
//
// The onboarding questionnaire, in one place. The welcome wizard shows these
// in order, one per screen; the server checks answers against this list.
// Change wording here; keys are stored in client_intake.answers, so do not
// rename a key once clients have answered.

const QUESTIONS = [
  {
    key: 'business_name',
    label: 'What is your business name as it appears publicly?',
    example: 'Northside Family Dental',
    short: true,
  },
  {
    key: 'description',
    label: 'In two or three sentences, what does your company do, who does it serve, and what makes it distinct?',
    example: 'We are a family dental practice serving busy parents in north Austin. We offer evening and Saturday hours, and every visit starts on time.',
  },
  {
    key: 'focus_area',
    label: "What is your company's primary focus area?",
    example: 'Technology, real estate, wellness, non-profit, hospitality',
    short: true,
  },
  {
    key: 'perception',
    label: 'What should people think or feel about you after seeing your content?',
    example: 'That we are the friendliest, most reliable dentist in town, and that a visit is nothing to dread.',
  },
  {
    key: 'audience',
    label: 'Describe your ideal online audience member.',
    example: 'A parent in their 30s or 40s with two kids, short on time, who wants a practice the whole family can use.',
  },
  {
    key: 'outcome',
    label: 'What business result do you want from an active online presence?',
    example: 'More new-patient bookings, especially families. Other common answers: leads, hires, donations, event sign-ups.',
  },
  {
    key: 'story',
    label: "What's the overarching story you want your content to tell?",
    example: 'A neighborhood practice that grew up with its patients, where people are known by name.',
  },
  {
    key: 'handles',
    label: 'Your website and social handles.',
    example: 'northsidedental.com, @northsidedental on Instagram, Northside Family Dental on LinkedIn',
  },
  {
    key: 'on_camera',
    label: 'Who will be on camera? Their name, title, and how to pronounce it.',
    example: 'Dr. Maria Okafor, owner and lead dentist, pronounced oh-KAH-for',
  },
  {
    key: 'voice',
    label: 'Your brand voice in three words, plus any topics or claims to avoid.',
    example: 'Warm, plain-spoken, reassuring. Avoid: pricing, comparisons to other practices, medical claims.',
  },
  {
    key: 'admired',
    label: 'Two or three accounts whose content you admire.',
    example: '@drsmilesatx on Instagram, Mayo Clinic on LinkedIn',
  },
]

const PLATFORMS = [
  { key: 'linkedin', label: 'LinkedIn' },
  { key: 'instagram', label: 'Instagram' },
  { key: 'facebook', label: 'Facebook' },
  { key: 'tiktok', label: 'TikTok' },
  { key: 'youtube', label: 'YouTube' },
]

// How many platforms each plan includes.
const PLATFORM_LIMIT = { pulse: 2 }

const MAX_ANSWER = 2000

// Cal.com pages, one pair per producer (each event has a single fixed host).
// The wizard opens the client's producer's Pulse page with their email filled
// in, and makeup emails link to that producer's makeup page.
const CAL = 'https://cal.com/team/glowing-moon-media/'
const PRODUCER_LINKS = {
  'hector@glowingmoonmedia.com': { pulse: CAL + 'pulse-with-hector', makeup: CAL + 'pulse-makeup-call-with-hector' },
  'ev@glowingmoonmedia.com':     { pulse: CAL + 'pulse-ev',          makeup: CAL + 'pulse-makeup' },
}
// No producer set yet: Hector's pages.
const DEFAULT_PRODUCER = 'hector@glowingmoonmedia.com'

function linksFor(producerEmail) {
  return PRODUCER_LINKS[String(producerEmail || '').toLowerCase()] || PRODUCER_LINKS[DEFAULT_PRODUCER]
}

// Email of the client's producer, or null.
async function producerEmail(supabase, client) {
  if (!client || !client.producer_id) return null
  const { data } = await supabase
    .from('user_roles').select('email').eq('user_id', client.producer_id).limit(1)
  return (data && data[0] && data[0].email) || null
}

const PULSE_BOOKING_URL = linksFor(DEFAULT_PRODUCER).pulse

module.exports = { QUESTIONS, PLATFORMS, PLATFORM_LIMIT, MAX_ANSWER, PULSE_BOOKING_URL, linksFor, producerEmail }
