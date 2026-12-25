// The medals every installation starts with (script 1.6.0). They are copied into the medal_defs table once (INSERT OR IGNORE),
// after that the admin can change or switch them off on the /database site. Image links are Danbooru CDN files.
//
// source "stat":   a number read from the person's own Danbooru profile page (uploads, approvals, post_changes, translated_posts, flags, account_years)
// source "tag":    how many posts the person uploaded with a tag (req = the tag)
// source "search": how many posts a Danbooru search finds (req = the search, {name} is replaced by the person's name)

// age_years (2.2.0) is the person's age from their public birthday; it is worked out by the viewer's script, never read from Danbooru.
// 2.2.2: every number of the profile's statistics table can be a medal (see STAT_KEYS_MORE in badges.js); level_rank = 1 Member, 2 Gold, 3 Platinum, 4 Builder,
// 5 Contributor, 6 Approver, 7 Moderator, 8 Admin, 9 Owner; past_names = how many earlier names the profile lists.
export const STAT_SOURCES = [
  'uploads', 'approvals', 'post_changes', 'translated_posts', 'flags', 'account_years', 'age_years',
  'note_changes', 'deleted_posts', 'favorites', 'votes_posts', 'votes_comments', 'votes_forum_posts', 'favorite_groups', 'wiki_changes', 'artist_changes',
  'commentary_changes', 'pool_changes', 'forum_posts', 'comments', 'commented_posts', 'appeals', 'feedback_positive', 'feedback_neutral', 'feedback_negative',
  'past_names', 'level_rank',
  // counted by this site itself (2.5.0, visits.js)
  'friend_count', 'like_count', 'visit_count',
];

// effect "tint": levels 2-4 of a one-icon medal get a grey / gold / purple tint. effect "tiers": no tint, the tag badge look instead (level 1 grey, 2 normal, 3 white glow, 4 gold glow)
export const MEDAL_EFFECTS = ['tint', 'tiers'];

const CDN = 'https://cdn.donmai.us/original/';

export const BUILTIN_MEDALS = [
  {
    id: 'uploads',
    name: 'Power uploader',
    kind: 'progress',
    source: 'stat',
    req: 'uploads',
    levels: [500, 2000, 10000, 50000],
    unit: 'posts',
    sort: 10,
    icons: [
      CDN + '21/28/2128c19f0472206e3fb9929b0924554a.png', // bronze
      CDN + '9e/13/9e137223946ca1febc77098a76952e65.png', // silver
      CDN + 'f9/1d/f91d1a7115c98368cb612182045d2367.png', // gold
      CDN + '45/1e/451ea655cbd4a1e57adaec31910bb83f.png', // platinum
    ],
  },
  {
    id: 'approvals',
    name: 'Approver',
    kind: 'progress',
    source: 'stat',
    req: 'approvals',
    levels: [500, 2000, 10000, 50000],
    unit: 'approvals',
    sort: 20,
    icons: [CDN + '67/f6/67f6569072b4f1eb987863fc35dcc51a.png'],
  },
  {
    id: 'gardener',
    name: 'Gardener',
    kind: 'progress',
    source: 'stat',
    req: 'post_changes',
    levels: [1000, 5000, 25000, 100000],
    unit: 'post changes',
    sort: 30,
    icons: [CDN + '3e/a0/3ea0267f2e9b395e301983cc3fbb15f0.png'],
  },
  {
    id: 'flagger',
    name: 'Flagger',
    kind: 'progress',
    source: 'stat',
    req: 'flags',
    levels: [50, 200, 1000, 5000],
    unit: 'flags',
    sort: 40,
    icons: [CDN + '79/ca/79ca031d27da4ecb507e0a147795991e.png'],
  },
  {
    id: 'translator',
    name: 'Translator',
    kind: 'progress',
    source: 'stat',
    req: 'translated_posts',
    levels: [50, 200, 1000, 5000],
    unit: 'posts translated',
    sort: 50,
    icons: [CDN + '91/07/910799813dc0ed19fe371f183a6e3b67.gif'],
  },
  {
    id: 'fell_again',
    name: 'Fell for it again',
    kind: 'progress',
    source: 'search',
    req: 'approver:{name} ai-generated',
    levels: [5, 20, 50, 100],
    unit: 'ai-generated posts approved',
    sort: 60,
    icons: [CDN + '78/42/78424bf9ec3ec091e8981ae435160f5a.png'],
  },
  {
    id: 'oldge',
    name: 'Oldge',
    kind: 'progress',
    source: 'stat',
    req: 'account_years',
    levels: [1, 3, 7, 12],
    unit: 'years on Danbooru',
    sort: 70,
    icons: [CDN + '21/4b/214b3a75fa9cfd19acef0330ed0c17b9.webp'],
  },
  {
    id: 'unc',
    name: 'Unc',
    kind: 'progress',
    source: 'stat',
    req: 'age_years',
    levels: [20, 30, 40, 50],
    unit: 'years old',
    sort: 80,
    effect: 'tiers',
    icons: [CDN + '9d/9a/9d9a16883bbd87f88f767a00c039bf40.jpg'],
  },
];
