// Existing catalog records and city defaults still reference their original SVG URLs.
const landmarkPlaceholder = /^\/cities\/(hyderabad|bangalore|chennai|mumbai|delhi|kolkata|pune|vizag)\.svg$/;

export function junctionArtwork(image: string) {
  return image.replace(landmarkPlaceholder, '/cities/$1-landmark.webp');
}
