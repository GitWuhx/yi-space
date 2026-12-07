import type { UserProfile, Settings } from './types';

export const defaultUserProfile: UserProfile = { name: '我', avatar: 'builtin:logo', description: '' };
export const userProfile = (settings: Settings): UserProfile => settings.userProfile ?? defaultUserProfile;
