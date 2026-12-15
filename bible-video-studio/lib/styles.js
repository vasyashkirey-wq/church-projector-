// Готові стилі картинок і тони оповіді. Стиль проєкту може відрізнятися від стилю каналу з налаштувань.

const IMAGE_STYLES = {
  painted2d: {
    name: 'Мальований 2D (паспорт стилю)',
    prompt: 'Classic hand-drawn 2D animated feature film style: near-realistic proportions, elegant expressive ink line work, painted gouache backgrounds with visible soft brush strokes, stylized simplified shapes, NOT photorealistic. Dramatic warm lighting, one main light source. Palette: deep indigo #1B1F3B, blue #2E4A7D, warm gold #F2C14E, cream #FFF1D0, sand #D9B98A, terracotta #B5562F, olive #6B7B3A. No text, no letters.',
  },
  cinematic3d: {
    name: 'Кіно-3D-анімація',
    prompt: 'Cinematic 3D animated feature film still: stylized but believable characters with expressive faces and slightly exaggerated features, detailed skin, hair and fabric textures, rugged ancient Near Eastern clothing. Epic natural locations (rocky canyons, deserts, ancient towns). Warm golden-hour light, volumetric dust and haze, shallow depth of field, dynamic camera angle, rich contrast, movie color grading. Not photorealistic, not a cartoon for toddlers. No text, no letters.',
  },
  storybook: {
    name: 'Дитяча книжка (акварель)',
    prompt: 'Warm children\'s picture-book illustration: soft watercolor and colored pencil textures, gentle rounded shapes, friendly faces, light cream paper background showing through, calm pastel palette with warm gold accents. No text, no letters.',
  },
};

const TONES = {
  classic: {
    name: 'Класичний: близько до тексту, спокійно',
    prompt: '',
  },
  modern: {
    name: 'Сучасний: розмовною мовою, з гумором',
    prompt: 'Tone: tell the story in lively modern colloquial language, as if telling it to a friend: short punchy sentences, vivid everyday comparisons and light humor about the situations and the people\'s reactions. Modern expressions are welcome, but keep the facts of the passage exact, never mock God, Scripture or faith, keep it suitable for a family audience, and keep God\'s own words exactly as in the Bible text.',
  },
  kids: {
    name: 'Для дітей: просто й тепло',
    prompt: 'Tone: simple words a 7-year-old understands, warm and gentle, short sentences, one idea at a time, a little wonder and smiles, no frightening details.',
  },
};

module.exports = { IMAGE_STYLES, TONES };
