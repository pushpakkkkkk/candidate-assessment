// Built-in question sets offered on the "New test" page.
// To add one: drop a JSON file here (same shape as india.json) and list it below.
import india from './india.json' with { type: 'json' };
import international from './international.json' with { type: 'json' };

export default [
  { id: 'india', ...india },
  { id: 'international', ...international },
];
