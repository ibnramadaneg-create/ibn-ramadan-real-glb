export type CharacterActivity = 'executing' | 'success' | 'error' | null;
export type CharacterEnvironment = 'general' | 'web' | 'ai' | 'business' | 'finance' | 'media';

let activity: CharacterActivity = null;
let expiresAt = 0;
let environment: CharacterEnvironment = 'general';

export function setCharacterActivity(next: CharacterActivity, duration = 0) {
  activity = next;
  expiresAt = duration ? performance.now() + duration : 0;
}

export function getCharacterActivity(): CharacterActivity {
  if (expiresAt && performance.now() >= expiresAt) setCharacterActivity(null);
  return activity;
}

export function getCharacterEnvironment() { return environment; }

// Select lighting from words actually received in a transcription.
export function updateCharacterEnvironment(text: string) {
  const topics: [CharacterEnvironment, RegExp][] = [
    ['finance', /ماليه|مالية|مالي|ميزاني|ارباح|أرباح|finance|financial|budget|revenue/i],
    ['web', /موقع|مواقع|برمج|website|coding|frontend|backend/i],
    ['media', /إعلان|اعلان|إعلانات|اعلانات|سوشيال|advertis|marketing|social media/i],
    ['business', /شرك|أعمال|اعمال|عملاء|مشروع|business|customer|project/i],
    ['ai', /ذكاء اصطناعي|ذكاء صناعي|artificial intelligence|\bAI\b|machine learning/i],
  ];
  const match = topics.find(([, pattern]) => pattern.test(text));
  if (match) environment = match[0];
}
