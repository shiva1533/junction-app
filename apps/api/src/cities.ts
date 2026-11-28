import { Junctions } from './models.js';

const cities = [
  ['hyderabad', 'Hyderabad', 'Hangout', 'From late-night chai to new connections, pull up a chair in the City of Pearls.'],
  ['bangalore', 'Bangalore', 'Tech', 'Talk tech, swap side projects or unwind with the Garden City.'],
  ['chennai', 'Chennai', 'Culture', 'From Marina Beach to movie nights, discover what’s on Chennai’s mind.'],
  ['mumbai', 'Mumbai', 'Hangout', 'Meet the people behind the city that stays up late.'],
  ['delhi', 'Delhi', 'Culture', 'Trade stories over a virtual cup of chai in the capital.'],
  ['kolkata', 'Kolkata', 'Culture', 'An adda for curious minds, conversations and good company.'],
  ['pune', 'Pune', 'Tech', 'A spot for student life, new ideas and easy conversation.'],
  ['vizag', 'Vizag', 'Hangout', 'Settle into a conversation with the coastal city.'],
] as const;

export async function seedCities() {
  const now = new Date();
  await Junctions.bulkWrite(cities.map(([slug, city, category, description]) => ({
    updateOne: { filter: { slug }, update: { $setOnInsert: {
      slug, city, category, description, name: city + ' Junction', image: '/cities/' + slug + '.svg', isActive: true,
      createdAt: now, updatedAt: now,
    } }, upsert: true, timestamps: false },
  })));
}
