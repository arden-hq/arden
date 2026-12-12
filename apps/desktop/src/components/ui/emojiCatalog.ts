import { normalizeReactionEmoji } from "@arden-hq/protocol/chat";

interface EmojiEntry {
  readonly emoji: string;
  readonly keywords: ReadonlyArray<string>;
}

export interface EmojiSection {
  readonly title: string;
  readonly entries: ReadonlyArray<EmojiEntry>;
}

export const QUICK_REACTIONS: ReadonlyArray<string> = ["👍", "❤️", "😂", "❓", "👎", "🔥"];

export function quickReactionChoices(selected: string | undefined): ReadonlyArray<string> {
  return selected === undefined || QUICK_REACTIONS.includes(selected)
    ? QUICK_REACTIONS
    : [...QUICK_REACTIONS, selected];
}

const COMMON = `
👍 thumbs up yes like approve ok good agree
👎 thumbs down no dislike disagree bad
❤️ heart love red like
🔥 fire hot lit great awesome
😂 joy laugh tears lol haha funny
❓ question what huh ask confused
🤔 think thinking hmm consider
📌 pin pinned important save
👀 eyes look see watching looking
✅ check done yes complete approved
🎉 tada party celebrate congrats hooray
🙏 pray please thanks thank you grateful
💯 hundred perfect score keep it 100
💡 bulb idea light insight
🔁 repeat redo again loop retry
👏 clap applause bravo congrats
`;

const SMILEYS = `
😀 grin smile happy
😃 smile happy joy
😄 smile laugh happy
😁 grin beam teeth
😆 laugh squint haha
😅 sweat relief phew nervous
🤣 rofl rolling laugh lol
🙂 smile slight ok
🙃 upside down silly irony
😉 wink
😊 blush smile happy
😇 angel innocent halo
🥰 love hearts adore
😍 heart eyes love
🤩 star struck wow amazing
😘 kiss love
😋 yum tasty
😛 tongue playful
😜 wink tongue joke
🤪 zany crazy goofy
🤗 hug thanks
🤭 oops giggle hand
🫡 salute yes sir respect on it
🫢 gasp surprise oops
🤫 shush quiet secret
🤐 zip quiet secret
🤨 raised eyebrow skeptical doubt
😐 neutral meh
😑 expressionless blank
😶 speechless silent
😏 smirk sly
😒 unamused meh annoyed
🙄 eye roll whatever
😬 grimace awkward yikes oops
😮‍💨 exhale relief sigh phew
😌 relieved calm content
😔 pensive sad
😴 sleep zzz tired bored
😵‍💫 spiral dizzy confused
🤯 mind blown exploding wow
🥵 hot sweat
🥶 cold freezing
🥴 woozy dizzy drunk
🤠 cowboy yeehaw
🥳 party celebrate birthday
😎 cool sunglasses
🤓 nerd geek glasses
🧐 monocle inspect curious
😕 confused unsure
🫤 diagonal mouth meh unsure
😟 worried concerned
🙁 frown sad
😮 open mouth wow surprised
😯 hushed surprised
😲 astonished shocked
😳 flushed embarrassed
🥺 pleading puppy please
🥹 holding tears moved grateful
😨 fearful scared
😰 anxious sweat nervous
😥 sad relieved disappointed
😢 cry sad tear
😭 sob cry bawling
😱 scream shocked horror
😞 disappointed sad
😩 weary tired ugh
🥱 yawn bored tired
😤 triumph huff determined
😡 angry mad rage
😈 devil mischief
😠 angry mad
🤬 cursing swearing furious
💀 skull dead dying lol
☠️ skull crossbones danger
🤡 clown silly
👻 ghost boo
🤖 robot bot ai
🙈 see no evil monkey embarrassed
🙊 speak no evil monkey oops
`;

const HANDS = `
👌 ok perfect fine
🤌 pinched italian chef
🤏 pinch tiny little
✌️ peace victory two
🤞 fingers crossed luck hope
🤙 call shaka hang loose
👈 point left
👉 point right
👆 point up above
👇 point down below
☝️ index up one first
👋 wave hello hi bye
✋ hand stop high five
🙌 raise hands celebrate hooray yay
🫶 heart hands love thanks
🤝 handshake deal agree partnership
✍️ write writing note
💪 muscle strong flex strength
🫵 point you
🧠 brain smart think idea
🫂 hug people support
🤷 shrug dunno whatever unsure
🤦 facepalm doh ugh
🙋 raise hand question me
🙇 bow sorry thanks respect
🙅 no gesture stop nope
`;

const SYMBOLS = `
💙 blue heart
💜 purple heart
🧡 orange heart
💛 yellow heart
💚 green heart
🖤 black heart
🤍 white heart
💖 sparkling heart
❤️‍🔥 heart fire passion
💔 broken heart sad
✔️ check mark done
❌ cross no wrong cancel x
➕ plus add
➖ minus remove
❗ exclamation important bang
⁉️ interrobang what
⚠️ warning caution careful alert
🚫 prohibited forbidden no
⛔ no entry stop
🛑 stop sign halt
🔴 red circle record
🟢 green circle go
🔵 blue circle
⭐ star favorite great
🌟 glowing star shine
✨ sparkles magic new shiny
⚡ zap lightning fast quick power
💤 zzz sleep later
💬 speech bubble comment talk
💭 thought bubble thinking
🔄 refresh reload sync
⏸️ pause hold
▶️ play start go
🆕 new
🆘 sos help
♻️ recycle reuse
➡️ right arrow next
↩️ return undo back
`;

const OBJECTS = `
🎊 confetti celebrate
🥂 cheers toast celebrate
🎂 cake birthday
🎁 gift present
🏆 trophy win winner champion
🥇 first gold medal win
🏅 medal award
🎯 target bullseye goal focus spot on
🚀 rocket launch ship fast deploy
🏁 finish flag done
🚩 red flag warning concern
📝 memo note write notes
📋 clipboard list
📚 books read study
📅 calendar date schedule
⏰ alarm clock reminder time later
⏳ hourglass waiting time
⌛ hourglass done time
⏱️ stopwatch timer
🔔 bell notify reminder
📣 megaphone announce
🔍 search look find magnify
🔑 key access
🔒 lock locked secure private
🛠️ tools build fix
🔧 wrench fix
⚙️ gear settings config
🧩 puzzle piece fit
🧪 test tube experiment
🧭 compass direction
💻 laptop computer code
📱 phone mobile
💾 save disk floppy
📦 package box ship
📈 chart up growth increase
📉 chart down decline decrease
📊 bar chart stats data
💰 money bag
✏️ pencil edit
✂️ scissors cut
🗑️ trash delete bin
📧 email mail
🔗 link chain url
🪄 wand magic
🎨 art paint palette design
🎧 headphones listen
☕ coffee break
🍺 beer cheers
🍕 pizza
🍿 popcorn watching drama
🍩 donut
🎵 music note
🎮 game controller play
🎲 dice random chance
✈️ plane travel
📍 location pin place
📎 paperclip attach
📖 book read
🔓 unlock open
🖥️ desktop computer
⌨️ keyboard type
📤 outbox send
🌈 rainbow
☀️ sun sunny bright
❄️ snow cold freeze
🌊 wave ocean water
🌱 seedling grow new start
🍀 clover luck lucky
🌸 blossom flower spring
🐛 bug caterpillar
🐢 turtle slow
🦄 unicorn magic
🐶 dog puppy
🐱 cat kitty
`;

function parse(block: string): ReadonlyArray<EmojiEntry> {
  return block
    .trim()
    .split("\n")
    .map((line) => {
      const [emoji = "", ...keywords] = line.trim().split(/\s+/);
      return { emoji, keywords };
    });
}

export const EMOJI_SECTIONS: ReadonlyArray<EmojiSection> = [
  { title: "Common", entries: parse(COMMON) },
  { title: "Smileys", entries: parse(SMILEYS) },
  { title: "Hands", entries: parse(HANDS) },
  { title: "Symbols", entries: parse(SYMBOLS) },
  { title: "Objects", entries: parse(OBJECTS) }
];

export interface EmojiSearch {
  readonly typed: string | undefined;
  readonly sections: ReadonlyArray<EmojiSection>;
}

export function searchEmoji(query: string): EmojiSearch {
  const emoji = normalizeReactionEmoji(query);
  if (emoji !== undefined) {
    const sections = EMOJI_SECTIONS.map((section) => ({
      title: section.title,
      entries: section.entries.filter((entry) => entry.emoji === emoji)
    })).filter((section) => section.entries.length > 0);
    return { typed: sections.length === 0 ? emoji : undefined, sections };
  }
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { typed: undefined, sections: EMOJI_SECTIONS };
  const matches = (entry: EmojiEntry) =>
    words.every((word) => entry.keywords.some((keyword) => keyword.startsWith(word)));
  return {
    typed: undefined,
    sections: EMOJI_SECTIONS.map((section) => ({
      title: section.title,
      entries: section.entries.filter(matches)
    })).filter((section) => section.entries.length > 0)
  };
}
