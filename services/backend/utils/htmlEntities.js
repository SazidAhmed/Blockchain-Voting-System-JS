// Reverses what express-validator's escape() did to stored election text:
// & < > " ' / \ ` became &amp; &lt; &gt; &quot; &#x27; &#x2F; &#x5C; &#96;.
// Rows edited through the admin panel were escaped again on every save, so the
// decoding repeats until the text stops changing. Text that really contained
// an entity such as "&amp;" before it was escaped cannot be told apart.

const ENTITIES = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#x27;": "'",
  "&#x2F;": "/",
  "&#x5C;": "\\",
  "&#96;": "`",
};
const ENTITY_PATTERN = /&(?:amp|lt|gt|quot|#x27|#x2F|#x5C|#96);/g;
const MAX_ROUNDS = 5;

function decodeValidatorEntities(text) {
  if (typeof text !== "string") return text;
  let current = text;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const next = current.replace(ENTITY_PATTERN, (entity) => ENTITIES[entity]);
    if (next === current) break;
    current = next;
  }
  return current;
}

module.exports = { decodeValidatorEntities };
