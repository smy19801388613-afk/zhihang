import type { CityPreference, InterviewMessage, Profile } from '../shared/types.ts';

// The model can name cities outside this list. These common names also support
// old conversations without structured replies and offline exploration.
const common = ['北京', '上海', '深圳', '广州', '杭州', '成都', '南京', '武汉', '苏州', '西安', '天津', '重庆', '长沙', '合肥', '佛山', '东莞', '珠海', '厦门', '青岛', '郑州', '远程'];
const normalize = (name: string) => name.trim().replace(/市$/u, '');
const unique = (values: string[]) => [...new Set(values)];
const unrestricted = /不限城市|城市不限|不限地点|地点不限|全国(?:都可|均可|不限|都行)?|哪里都行|取消城市限制/u;
const negative = '(?:暂时?|先|也|都|再|就|完全|明确)*(?:不(?:再|太|想|愿意)?(?:考虑|接受|去|看|选|要|投|想去|愿去)|排除|拒绝|不要|不行|不可以)';
const negativeBefore = new RegExp(negative + '(?:去|在|到|掉|了|的岗位|城市|地区|：|:)*$','u');
const negativeAfter = new RegExp('^(?:市|的岗位|的工作|这边|我)*' + negative,'u');
const reverse = /(?:不再排除|不排除|取消排除|重新考虑|不想排除)$/u;
const explicitOnly = /(?:只(?:想|愿意)?(?:看|考虑|接受|去|在|投|要)|仅(?:看|限|考虑))(?:在|去|到|：|:)?$/u;
const additive = /也可以|也行|也能|也接受|加上|增加|再加|重新考虑|不再排除|取消排除|也考虑|还可以/u;

function localUpdate(previous: CityPreference, input: string, extra: string[] = []) {
  const names = unique([...common, ...previous.include, ...previous.exclude, ...extra])
    .filter(name => name !== '城市不限' && /^[\p{L}]{2,24}$/u.test(name)).sort((a,b) => b.length - a.length);
  const token = new RegExp(names.join('|'), 'gu');
  const exclude = new Set(previous.exclude);
  let include = previous.include.slice(), replaced = false;
  const latestNegatives = new Set<string>();
  let only = false;
  for (const clause of input.replace(/[ \t]/g, '').split(/[，,。；;!?！？\n]|但是|不过|而是|但/u)) {
    if (unrestricted.test(clause)) {
      include = ['城市不限']; exclude.clear(); latestNegatives.clear(); replaced = true; only = false;
    }
    const mentions = [...clause.matchAll(token)];
    for (let i = 0; i < mentions.length; i++) {
      const start = i;
      // “不考虑上海、深圳” and “上海和深圳都不考虑” share one cue.
      while (mentions[i + 1] && /^(?:市)?(?:、|和|或|以及|跟|\/|及|或者)$/u.test(clause.slice(mentions[i].index! + mentions[i][0].length, mentions[i + 1].index))) i++;
      const before = clause.slice(0, mentions[start].index);
      const after = clause.slice(mentions[i].index! + mentions[i][0].length, mentions[i + 1]?.index);
      const denied = !reverse.test(before) && (negativeBefore.test(before) || negativeAfter.test(after));
      if (!denied && explicitOnly.test(before)) { include = []; only = true; }
      for (const [name] of mentions.slice(start, i + 1)) {
        if (denied) {
          exclude.add(name); latestNegatives.add(name); include = include.filter(city => city !== name);
        } else {
          if (!replaced && !additive.test(clause)) include = [];
          replaced = true;
          include = [...include.filter(city => city !== '城市不限'), name];
          exclude.delete(name); latestNegatives.delete(name);
        }
      }
    }
  }
  return { preference: { include: unique(include), exclude: [...exclude] }, latestNegatives, only };
}

// Stored assistant snapshots contain conversation overrides only. Editing the
// profile still changes the default when the user never specified a location.
export function conversationCities(messages: InterviewMessage[]): CityPreference {
  const snapshot = messages.findLastIndex(message => message.role === 'assistant' && !!message.cityPreference);
  let preference: CityPreference = messages[snapshot]?.cityPreference ?? { include: [], exclude: [] };
  for (const message of messages.slice(snapshot + 1)) {
    if (message.role === 'user') preference = localUpdate(preference, message.content).preference;
  }
  return preference;
}

export function modelCities(messages: InterviewMessage[], proposal: CityPreference | null): CityPreference {
  const latest = messages.at(-1);
  if (latest?.role !== 'user') return conversationCities(messages);
  const previous = conversationCities(messages.slice(0,-1));
  const evidence = [latest.content, ...previous.include, ...previous.exclude].join('\n');
  const grounded = (names: string[]) => unique(names.map(normalize).filter(name =>
    name === '城市不限' ? unrestricted.test(evidence) : /^[\p{L}]{2,24}$/u.test(name) && evidence.includes(name)));
  const suggested = proposal ? { include: grounded(proposal.include), exclude: grounded(proposal.exclude) } : previous;
  const local = localUpdate(previous, latest.content, [...suggested.include, ...suggested.exclude]);
  if (proposal && proposal.include.length && !suggested.include.length) return local.preference;
  // Even a malformed interpretation must never send an explicit rejection
  // back to the search provider as a desired city.
  const retained = previous.exclude.filter(name => local.preference.exclude.includes(name));
  const exclude = unique([...suggested.exclude, ...retained, ...local.latestNegatives]);
  let include = suggested.include;
  if (local.only) {
    // “只看” supersedes the previous shortlist even when the model repeats it.
    const matching = include.filter(name => local.preference.include.includes(name));
    include = proposal && matching.length ? matching : local.preference.include;
  }
  return { include: include.filter(name => !exclude.includes(name)), exclude };
}

export function discoveryLocation(profile: Profile, messages: InterviewMessage[], preference = conversationCities(messages)) {
  const defaults = profile.city.split(/[、,，/或\s]+/u).filter(Boolean);
  const include = preference.include.length ? preference.include : defaults;
  const city = include.filter(name => !preference.exclude.includes(normalize(name))).join('、');
  const excludedCities = preference.exclude;
  const description = (city || '暂不限定') + (excludedCities.length ? '，排除' + excludedCities.join('、') : '');
  return { city, excludedCities, description };
}
