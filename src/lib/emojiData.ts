/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The emoji the chat's picker offers (components/chat/EmojiPicker.tsx), by
// group, each with a few English words to search by. A fixed list kept in the
// code on purpose (no package, no download at run time, works offline); one
// entry is "😀 grin smile happy" — the emoji first, then its words.
// Skin-tone variants are left out: the person's keyboard still offers them.

export interface EmojiGroup {
  id: string;
  label: string;
  icon: string;
  items: string[];
}

export const EMOJI_GROUPS: EmojiGroup[] = [
  {
    id: 'smileys', label: 'Smileys', icon: '😀',
    items: [
      '😀 grin smile happy', '😃 smile happy open', '😄 smile laugh happy', '😁 grin beam teeth', '😆 laugh squint', '😅 sweat smile relief nervous', '🤣 rofl rolling laugh lol', '😂 joy tears laugh lol', '🙂 slight smile', '🙃 upside down', '😉 wink', '😊 blush smile happy', '😇 angel halo innocent', '🥰 love hearts adore', '😍 heart eyes love', '🤩 star struck wow', '😘 kiss blow', '😗 kiss', '😚 kiss closed eyes', '😙 kiss smile', '🥲 smile tear touched', '😋 yum tasty delicious', '😛 tongue', '😜 wink tongue crazy', '🤪 zany crazy goofy', '😝 squint tongue', '🤑 money mouth rich', '🤗 hug hugging', '🤭 giggle hand mouth oops', '🤫 shush quiet secret', '🤔 think thinking hmm', '🤐 zipper mouth secret', '🤨 raised eyebrow doubt', '😐 neutral', '😑 expressionless', '😶 no mouth speechless', '😏 smirk', '😒 unamused', '🙄 eye roll', '😬 grimace awkward', '🤥 lying pinocchio', '😌 relieved calm', '😔 pensive sad', '😪 sleepy', '🤤 drool', '😴 sleep zzz tired', '😷 mask sick', '🤒 fever thermometer sick', '🤕 injured bandage', '🤢 nauseated sick', '🤮 vomit', '🤧 sneeze', '🥵 hot sweating', '🥶 cold freezing', '🥴 woozy dizzy', '😵 dizzy', '🤯 mind blown exploding', '🤠 cowboy', '🥳 party celebrate birthday', '😎 cool sunglasses', '🤓 nerd glasses', '🧐 monocle curious', '😕 confused', '😟 worried', '🙁 frown', '☹️ frown sad', '😮 open mouth surprised wow', '😯 hushed', '😲 astonished shocked', '😳 flushed embarrassed', '🥺 pleading puppy eyes please', '😦 frown open mouth', '😧 anguished', '😨 fearful scared', '😰 anxious sweat', '😥 sad relieved', '😢 cry tear sad', '😭 sob crying loud', '😱 scream fear shocked', '😖 confounded', '😣 persevere', '😞 disappointed', '😓 downcast sweat', '😩 weary tired', '😫 tired', '🥱 yawn bored', '😤 triumph steam angry', '😡 angry pout mad', '😠 angry mad', '🤬 cursing swearing', '😈 devil smile', '👿 devil angry', '💀 skull dead', '☠️ skull crossbones', '💩 poop', '🤡 clown', '👻 ghost', '👽 alien', '🤖 robot', '😺 cat smile', '😸 cat grin', '😹 cat joy', '😻 cat heart eyes', '🙈 see no evil monkey', '🙉 hear no evil monkey', '🙊 speak no evil monkey'
    ]
  },
  {
    id: 'gestures', label: 'Hands & people', icon: '👍',
    items: [
      '👍 thumbs up like yes ok good', '👎 thumbs down dislike no bad', '👌 ok perfect', '🤌 pinched fingers italian', '🤏 pinch small', '✌️ victory peace', '🤞 fingers crossed luck', '🤟 love you gesture', '🤘 rock on horns', '🤙 call me shaka', '👈 point left', '👉 point right', '👆 point up', '👇 point down', '☝️ index up one', '✋ raised hand stop', '🤚 raised back hand', '🖐️ hand fingers splayed', '🖖 vulcan spock', '👋 wave hello bye hi', '🤝 handshake deal agree', '👏 clap applause bravo', '🙌 raised hands celebrate hooray', '👐 open hands', '🤲 palms up', '🙏 pray thanks please folded hands', '✍️ writing hand', '💪 muscle strong biceps', '🦾 mechanical arm', '👀 eyes look see', '👁️ eye', '👅 tongue', '👄 mouth lips', '🧠 brain', '🫀 heart organ', '👶 baby', '🧒 child', '👦 boy', '👧 girl', '🧑 person adult', '👨 man', '👩 woman', '🧓 older person', '👴 old man', '👵 old woman', '👮 police officer', '👷 construction worker helmet', '💂 guard', '🕵️ detective', '👩‍⚕️ doctor nurse woman', '👨‍⚕️ doctor man', '👩‍🏫 teacher woman', '👨‍💻 technologist man computer', '👩‍💻 technologist woman computer', '🧑‍🔧 mechanic', '🧑‍🏭 factory worker', '🧑‍💼 office worker', '🤷 shrug dont know', '🤦 facepalm', '🙋 raising hand question', '💁 information desk', '🙆 gesture ok', '🙅 gesture no', '🙇 bow sorry thanks', '🚶 walking', '🏃 running', '💃 dancer dance', '🕺 man dancing', '🧘 yoga meditate'
    ]
  },
  {
    id: 'hearts', label: 'Hearts & symbols', icon: '❤️',
    items: [
      '❤️ red heart love', '🧡 orange heart', '💛 yellow heart', '💚 green heart', '💙 blue heart', '💜 purple heart', '🖤 black heart', '🤍 white heart', '🤎 brown heart', '💔 broken heart', '❣️ heart exclamation', '💕 two hearts', '💞 revolving hearts', '💓 beating heart', '💗 growing heart', '💖 sparkling heart', '💘 heart arrow cupid', '💝 heart ribbon gift', '💯 hundred perfect score', '💢 anger', '💥 boom collision', '💫 dizzy star', '💦 sweat drops water', '💨 dash wind fast', '🕳️ hole', '💬 speech bubble chat', '💭 thought bubble', '🗯️ anger bubble', '💤 zzz sleep', '✅ check mark done yes', '☑️ ballot check', '✔️ check', '❌ cross no wrong', '❎ cross button', '⭕ circle', '❗ exclamation important', '❓ question', '❕ white exclamation', '❔ white question', '‼️ double exclamation', '⁉️ exclamation question', '⚠️ warning caution', '🚫 prohibited no', '⛔ no entry', '🔞 no one under eighteen', '📵 no phones', '🔔 bell notification', '🔕 bell off mute', '➕ plus add', '➖ minus', '➗ divide', '✖️ multiply', '♻️ recycle', '🔁 repeat', '🔄 refresh arrows', '⬆️ up arrow', '⬇️ down arrow', '⬅️ left arrow', '➡️ right arrow', '↗️ up right', '🔝 top', '🔜 soon', '🆗 ok button', '🆕 new', '🆓 free', '🆙 up button', '🔴 red circle', '🟠 orange circle', '🟡 yellow circle', '🟢 green circle', '🔵 blue circle', '🟣 purple circle', '⚫ black circle', '⚪ white circle', '🟥 red square', '🟩 green square', '🟦 blue square'
    ]
  },
  {
    id: 'nature', label: 'Animals & nature', icon: '🐶',
    items: [
      '🐶 dog puppy', '🐱 cat kitten', '🐭 mouse', '🐹 hamster', '🐰 rabbit bunny', '🦊 fox', '🐻 bear', '🐼 panda', '🐨 koala', '🐯 tiger', '🦁 lion', '🐮 cow', '🐷 pig', '🐸 frog', '🐵 monkey', '🐔 chicken', '🐧 penguin', '🐦 bird', '🦆 duck', '🦅 eagle', '🦉 owl', '🦇 bat', '🐺 wolf', '🐴 horse', '🦄 unicorn', '🐝 bee', '🐛 bug caterpillar', '🦋 butterfly', '🐌 snail', '🐞 ladybug', '🐜 ant', '🕷️ spider', '🐢 turtle', '🐍 snake', '🦎 lizard', '🐙 octopus', '🦀 crab', '🐠 fish tropical', '🐟 fish', '🐬 dolphin', '🐳 whale', '🦈 shark', '🐊 crocodile', '🐘 elephant', '🦒 giraffe', '🐪 camel', '🐑 sheep', '🐐 goat', '🐓 rooster', '🌵 cactus', '🎄 christmas tree', '🌲 evergreen tree', '🌳 tree', '🌴 palm tree', '🌱 seedling plant', '🌿 herb leaf', '☘️ shamrock', '🍀 four leaf clover luck', '🍁 maple leaf autumn', '🍂 fallen leaf', '🌾 rice sheaf crop', '🌷 tulip', '🌹 rose flower', '🌺 hibiscus', '🌸 cherry blossom', '🌼 blossom', '🌻 sunflower', '☀️ sun sunny', '🌤️ sun small cloud', '⛅ sun behind cloud', '☁️ cloud', '🌧️ rain cloud', '⛈️ thunder storm', '🌩️ lightning cloud', '❄️ snowflake cold', '☃️ snowman', '🌈 rainbow', '⚡ lightning high voltage', '🔥 fire hot lit', '💧 droplet water', '🌊 wave ocean sea', '🌙 crescent moon', '⭐ star', '🌟 glowing star', '✨ sparkles', '🌍 earth globe', '🌎 earth americas', '🌏 earth asia', '🪐 planet saturn'
    ]
  },
  {
    id: 'food', label: 'Food & drink', icon: '🍔',
    items: [
      '🍏 green apple', '🍎 red apple', '🍐 pear', '🍊 orange tangerine', '🍋 lemon', '🍌 banana', '🍉 watermelon', '🍇 grapes', '🍓 strawberry', '🫐 blueberries', '🍈 melon', '🍒 cherries', '🍑 peach', '🥭 mango', '🍍 pineapple', '🥥 coconut', '🥝 kiwi', '🍅 tomato', '🍆 eggplant brinjal', '🥑 avocado', '🥦 broccoli', '🥬 leafy green', '🥒 cucumber', '🌶️ hot pepper chili', '🌽 corn', '🥕 carrot', '🥔 potato', '🍠 sweet potato', '🧄 garlic', '🧅 onion', '🍞 bread', '🥐 croissant', '🥖 baguette', '🥞 pancakes', '🧀 cheese', '🍗 chicken leg', '🥩 steak meat', '🍖 meat bone', '🥓 bacon', '🍔 burger hamburger', '🍟 fries', '🍕 pizza', '🌭 hot dog', '🥪 sandwich', '🌮 taco', '🌯 burrito wrap', '🥗 salad', '🍝 spaghetti pasta', '🍜 noodles ramen', '🍲 stew pot', '🍛 curry rice', '🍣 sushi', '🍤 shrimp', '🍙 rice ball', '🍚 rice', '🥚 egg', '🍳 fried egg cooking', '🍢 oden', '🍡 dango', '🍦 ice cream', '🍨 ice cream bowl', '🍩 donut', '🍪 cookie biscuit', '🎂 birthday cake', '🍰 cake slice', '🧁 cupcake', '🍫 chocolate', '🍬 candy sweet', '🍭 lollipop', '🍯 honey', '☕ coffee tea hot', '🍵 green tea', '🥛 milk glass', '🍼 baby bottle', '🧃 juice box', '🥤 cup straw soda', '🍺 beer', '🍻 beers cheers', '🥂 clinking glasses cheers', '🍷 wine', '🍸 cocktail', '🧊 ice', '🥄 spoon', '🍴 fork knife', '🍽️ plate dining'
    ]
  },
  {
    id: 'activities', label: 'Activities & travel', icon: '⚽',
    items: [
      '⚽ soccer football', '🏀 basketball', '🏈 american football', '⚾ baseball', '🎾 tennis', '🏐 volleyball', '🏉 rugby', '🎱 pool 8 ball', '🏓 ping pong', '🏸 badminton', '🏏 cricket', '🥊 boxing glove', '⛳ golf', '🎯 target bullseye goal', '🎮 video game controller', '🕹️ joystick', '🎲 dice game', '♟️ chess', '🧩 puzzle', '🎰 slot machine', '🎳 bowling', '🏆 trophy winner', '🥇 gold medal first', '🥈 silver medal', '🥉 bronze medal', '🏅 medal', '🎖️ military medal', '🎫 ticket', '🎪 circus tent', '🎭 theater masks', '🎨 art palette', '🎬 clapper board movie', '🎤 microphone', '🎧 headphones', '🎵 music note', '🎶 music notes', '🎹 piano keyboard', '🥁 drum', '🎸 guitar', '🎺 trumpet', '🎻 violin', '🚗 car', '🚕 taxi', '🚙 suv', '🚌 bus', '🚎 trolleybus', '🏎️ race car', '🚓 police car', '🚑 ambulance', '🚒 fire engine', '🚚 truck delivery', '🚛 lorry articulated', '🚜 tractor', '🏍️ motorcycle', '🛵 scooter', '🚲 bicycle', '🚂 train locomotive', '🚆 train', '🚇 metro subway', '✈️ airplane flight', '🛫 departure takeoff', '🛬 arrival landing', '🚁 helicopter', '🚀 rocket launch', '🛸 ufo', '🚢 ship', '⛵ sailboat', '🚤 speedboat', '⚓ anchor', '⛽ fuel pump petrol', '🚧 construction barrier', '🚦 traffic light', '🗺️ world map', '🧭 compass', '🏔️ mountain snow', '🏕️ camping', '🏖️ beach umbrella', '🏝️ island', '🏠 house home', '🏡 house garden', '🏢 office building', '🏥 hospital', '🏦 bank', '🏪 convenience store', '🏫 school', '🏭 factory', '🏗️ building construction', '🕌 mosque', '⛪ church', '🗼 tokyo tower', '🌃 night stars city', '🌅 sunrise', '🌆 city dusk'
    ]
  },
  {
    id: 'objects', label: 'Objects', icon: '💡',
    items: [
      '⌚ watch', '📱 phone mobile', '📲 phone arrow call', '☎️ telephone', '📞 telephone receiver', '📟 pager', '💻 laptop computer', '🖥️ desktop computer', '🖨️ printer', '⌨️ keyboard', '🖱️ mouse computer', '💽 disk', '💾 floppy save', '💿 cd', '📷 camera photo', '📸 camera flash', '📹 video camera', '🎥 movie camera', '📺 tv television', '📻 radio', '🔋 battery', '🔌 plug electric', '💡 light bulb idea', '🔦 flashlight', '🕯️ candle', '🧯 fire extinguisher', '🛢️ oil drum', '💸 money wings spend', '💵 dollar cash', '💴 yen', '💶 euro', '💷 pound', '💰 money bag', '💳 credit card', '🧾 receipt bill invoice', '💎 gem diamond', '⚖️ scale balance justice', '🔧 wrench tool', '🔨 hammer', '⛏️ pick', '🛠️ tools hammer wrench', '🔩 nut bolt', '⚙️ gear settings', '🧰 toolbox', '🧲 magnet', '🔫 water pistol', '💣 bomb', '🔪 knife', '🛡️ shield', '🔑 key', '🗝️ old key', '🔒 lock locked', '🔓 unlocked', '🔐 locked key', '🚪 door', '🪑 chair', '🛏️ bed', '🛋️ couch', '🚽 toilet', '🚿 shower', '🛁 bathtub', '🧴 lotion', '🧹 broom clean', '🧺 basket', '🧻 toilet paper', '🧼 soap', '🪣 bucket', '🛒 shopping cart', '📦 package box parcel', '📫 mailbox', '📬 mailbox mail', '📧 email', '✉️ envelope letter', '📩 envelope arrow', '📨 incoming envelope', '📤 outbox', '📥 inbox', '📮 postbox', '📝 memo note write', '📄 page document', '📃 page curl', '📑 bookmark tabs', '📊 bar chart report', '📈 chart up growth', '📉 chart down', '📋 clipboard', '📌 pushpin', '📍 round pushpin location', '📎 paperclip attach', '🖇️ linked paperclips', '📏 ruler', '📐 triangle ruler', '✂️ scissors', '🗃️ card file box', '🗄️ file cabinet', '🗑️ wastebasket trash delete', '📁 folder', '📂 open folder', '🗂️ dividers', '📅 calendar date', '📆 tear off calendar', '🗓️ spiral calendar', '📒 ledger', '📓 notebook', '📔 notebook cover', '📕 closed book', '📖 open book', '📗 green book', '📘 blue book', '📙 orange book', '📚 books', '🔖 bookmark', '🏷️ label tag', '🔍 magnifying glass search', '🔎 magnifying glass right', '🔬 microscope', '🔭 telescope', '📡 satellite antenna', '💉 syringe injection', '💊 pill medicine', '🩺 stethoscope', '🩹 bandage', '🧪 test tube', '🧬 dna', '🦠 microbe virus', '🎁 gift present', '🎈 balloon', '🎉 party popper tada congratulations', '🎊 confetti ball', '🎀 ribbon', '🏁 chequered flag finish', '🚩 triangular flag', '🏳️ white flag', '🏴 black flag', '⏰ alarm clock', '⏱️ stopwatch', '⏳ hourglass', '⌛ hourglass done', '🕐 one oclock clock'
    ]
  },
  {
    id: 'flags', label: 'Flags', icon: '🇧🇩',
    items: [
      '🇧🇩 bangladesh', '🇮🇳 india', '🇵🇰 pakistan', '🇱🇰 sri lanka', '🇳🇵 nepal', '🇨🇳 china', '🇯🇵 japan', '🇰🇷 south korea', '🇸🇬 singapore', '🇲🇾 malaysia', '🇹🇭 thailand', '🇦🇪 uae emirates', '🇸🇦 saudi arabia', '🇶🇦 qatar', '🇰🇼 kuwait', '🇬🇧 united kingdom uk', '🇺🇸 united states usa america', '🇨🇦 canada', '🇦🇺 australia', '🇩🇪 germany', '🇫🇷 france', '🇮🇹 italy', '🇪🇸 spain', '🇹🇷 turkey', '🇷🇺 russia', '🇧🇷 brazil', '🇿🇦 south africa', '🇪🇬 egypt', '🇳🇬 nigeria', '🇺🇳 united nations'
    ]
  }
];

export interface EmojiEntry {
  e: string;
  words: string;
}
export const EMOJI_ENTRIES: Record<string, EmojiEntry[]> = Object.fromEntries(
  EMOJI_GROUPS.map((g) => [
    g.id,
    g.items.map((s) => {
      const i = s.indexOf(' ');
      return { e: s.slice(0, i), words: s.slice(i + 1) };
    })
  ])
);
