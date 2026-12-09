// Built-in question sets offered on the "New test" page.
// To add one: drop a JSON file here (same shape as india.json) and list it below.
module.exports = [
  { id: 'india', ...require('./india.json') },
  { id: 'international', ...require('./international.json') },
];
