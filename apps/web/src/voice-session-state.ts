import { create } from 'zustand';

// The room host owns the engine. Only its current peer ID is shared so the
// direct-call UI can wait for the existing Junction voice session to end.
export const junctionVoice = create<{ peerId?: string }>(() => ({}));
