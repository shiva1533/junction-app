import type { CardSettings, Guest } from '@junction/shared';
import { profileImageUrl } from './api';
import { Avatar } from './ui';

export function ProfileCard({ person, avatarPreview, coverPreview }: {
  person: Guest & CardSettings & { username?: string; bio?: string }; avatarPreview?: string; coverPreview?: string;
}) {
  const cover = coverPreview || (person.coverPhoto && profileImageUrl(person.coverPhoto));
  return <div className="personal-card" data-card-theme={person.profileTheme ?? 'Moss'}>
    <div className="personal-cover" data-cover={person.coverPreset}>{cover && <img src={cover} alt=""/>}</div>
    <div className="personal-card-body">
      <Avatar avatar={person.avatar} photo={person.photo} preview={avatarPreview} large/>
      <strong>{person.nickname}</strong>
      {person.username && <small>@{person.username}</small>}
      {person.bio && <p>{person.bio}</p>}
    </div>
  </div>;
}
