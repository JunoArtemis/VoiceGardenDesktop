// 💬 Conversation prompts. Answering out loud without a script is the point:
// the voice has to hold while you're busy thinking. Decks run from easy small
// talk to self-reflection and phone role-plays (no visual cues — the hardest).
// All prompts are written for this app.

export interface Deck {
  id: string;
  title: string;
  emoji: string;
  blurb: string;
  prompts: string[];
  /** generic follow-ups that fit any answer in this deck */
  followups: string[];
}

export interface Scenario {
  id: string;
  title: string;
  emoji: string;
  /** who the app plays */
  partner: string;
  setup: string;
  /** what you're trying to do, shown to you */
  goal: string;
  /** scripted partner lines that work whatever you say (used without Claude) */
  lines: string[];
}

export const DECKS: Deck[] = [
  {
    id: "warmup",
    title: "Warm-up small talk",
    emoji: "☀️",
    blurb: "Easy everyday questions to get the voice going.",
    prompts: [
      "How has your day been so far?",
      "What did you have for breakfast, and was it any good?",
      "What's the weather like where you are, and do you like it?",
      "What are you looking forward to this week?",
      "What's something small that made you smile recently?",
      "How do you usually spend a slow Sunday?",
      "What's the last thing you watched that you'd recommend?",
      "What's your go-to drink when you're out somewhere?",
      "Tell me about your favourite place to walk around near you.",
      "What's a snack you could eat every single day?",
      "What's on your to-do list that you keep putting off?",
      "Are you more of a morning person or a night person? Why?",
      "What's a song that's been stuck in your head lately?",
      "What did you do last weekend?",
      "What's something you bought recently that turned out to be worth it?",
      "If you had a free afternoon tomorrow, how would you spend it?",
    ],
    followups: ["Oh nice — tell me a bit more about that.", "How come?", "Has it always been that way for you?"],
  },
  {
    id: "opinions",
    title: "Opinions & would-you-rather",
    emoji: "⚖️",
    blurb: "Pick a side and explain yourself.",
    prompts: [
      "Would you rather live by the sea or in the mountains? Why?",
      "Cats or dogs — and make your case.",
      "Is it better to plan a trip in detail or to just show up and see what happens?",
      "What's an overrated food, and what's an underrated one?",
      "Would you rather be able to talk to animals or speak every human language?",
      "Is it rude to be ten minutes late? Where do you draw the line?",
      "What's a popular opinion you just don't agree with?",
      "Books or films — which tells a story better?",
      "Would you rather have more free time or more money right now?",
      "Should you tell a friend the truth if it will hurt their feelings?",
      "What's the best season of the year, and why are the others wrong?",
      "Is social media mostly good or mostly bad for people?",
      "Would you rather be famous for something you did or quietly great at something you love?",
      "What's a habit everyone should pick up?",
      "City life or small-town life — which suits you?",
      "Is it ever okay to recline your seat on a plane?",
    ],
    followups: ["What would change your mind?", "What would the other side say to that?", "Has that ever caused an argument?"],
  },
  {
    id: "stories",
    title: "Tell me a story",
    emoji: "📖",
    blurb: "Short stories from your own life — beginnings, middles and endings.",
    prompts: [
      "Tell me about a time something went hilariously wrong.",
      "What's the best trip you've ever taken? Walk me through it.",
      "Tell me about a time you got lost, literally or otherwise.",
      "Describe a memorable meal and who you shared it with.",
      "Tell me about the first time you did something you were nervous about.",
      "What's a moment you were really proud of yourself?",
      "Tell me about a teacher or mentor who stuck with you.",
      "What's the strangest job or task you've ever had to do?",
      "Tell me about a time a stranger was unexpectedly kind to you.",
      "Describe a day that didn't go to plan but turned out great.",
      "What's a childhood memory that still makes you laugh?",
      "Tell me about a time you tried a new hobby.",
      "What's the most beautiful place you've seen in person?",
      "Tell me about a gift you'll never forget, given or received.",
      "Describe a time you had to make a quick decision under pressure.",
      "Tell me about a friendship that started in an unlikely way.",
    ],
    followups: ["What happened next?", "How did you feel right then?", "What did you learn from that?"],
  },
  {
    id: "self",
    title: "Getting to know yourself",
    emoji: "🪞",
    blurb: "Reflective questions about who you are, what you value and where you're headed.",
    prompts: [
      "What does a really good day look like for you, start to finish?",
      "What's something you believe now that you didn't believe five years ago?",
      "When do you feel most like yourself?",
      "What are three things you value most, and how do they show up in your life?",
      "What's a fear you've grown out of, and how did it happen?",
      "What's something people often misunderstand about you?",
      "Which compliment has meant the most to you?",
      "What would you do with your time if money didn't matter?",
      "What's a small ritual that keeps you grounded?",
      "What's something you're learning to forgive yourself for?",
      "Who has shaped the person you are today, and how?",
      "What does home mean to you?",
      "What are you most curious about right now?",
      "When was the last time you felt completely at peace?",
      "What would you tell your younger self if you could?",
      "What drains your energy, and what restores it?",
      "What's a boundary you've set that changed things for the better?",
      "What does success mean to you — not to anyone else, just you?",
      "What are you proud of that you rarely talk about?",
      "What do you want more of in the next year, and what do you want less of?",
      "What's something you used to hide about yourself that you now embrace?",
      "Which version of yourself are you growing into?",
      "How do you like to be cared for when you're having a hard time?",
      "What's a dream you've had for a long time that you haven't given up on?",
    ],
    followups: ["Why do you think that is?", "When did you first notice that about yourself?", "How does that show up day to day?"],
  },
  {
    id: "connect",
    title: "Getting to know each other",
    emoji: "🤝",
    blurb: "The questions you'd ask a new friend over coffee.",
    prompts: [
      "What's something you could talk about for hours?",
      "What's your favourite way to spend time with friends?",
      "What's a skill you'd love to learn from someone else?",
      "What's the best piece of advice anyone has given you?",
      "Who in your life always makes you laugh, and why?",
      "What's a tradition you love, from your family or one you started?",
      "What kind of music always gets you moving?",
      "What's the most interesting thing you've learned this year?",
      "If you could have dinner with anyone, who would it be and what would you ask?",
      "What's something you're really good at that people might not guess?",
      "What does a great friendship look like to you?",
      "What's a place you'd love to show someone you care about?",
      "What's a cause or community that matters to you?",
      "What's the last thing that genuinely surprised you?",
      "What are you excited about right now?",
      "What's a question you wish people asked you more often?",
    ],
    followups: ["What got you into that?", "Who else in your life shares that?", "What would you want someone to know about that?"],
  },
  {
    id: "interview",
    title: "Interview practice",
    emoji: "💼",
    blurb: "Classic job-interview questions, answered out loud.",
    prompts: [
      "Tell me a little about yourself.",
      "What drew you to this kind of work?",
      "Describe a challenge you faced at work or school and how you handled it.",
      "What's a strength you bring to a team?",
      "Tell me about a time you disagreed with someone and how it resolved.",
      "What's something you're working to get better at?",
      "Describe a project you're proud of.",
      "How do you handle a stressful week?",
      "Where would you like to be in a few years?",
      "Tell me about a time you made a mistake and what you did next.",
      "How would your friends or colleagues describe you?",
      "What kind of environment do you do your best work in?",
      "Why should we pick you?",
      "Do you have any questions for us?",
    ],
    followups: ["Can you give me a specific example?", "What did you learn from that?", "What would you do differently next time?"],
  },
  {
    id: "explain",
    title: "Describe & explain",
    emoji: "🧭",
    blurb: "Explain something step by step — lots of thinking while talking.",
    prompts: [
      "Describe the room you're in right now as if I'd never seen it.",
      "Explain how to make your favourite meal.",
      "Give me directions from your home to your favourite café.",
      "Explain a hobby of yours to someone who's never heard of it.",
      "Describe your ideal home in detail.",
      "Explain the plot of a film or book you love without spoiling the ending.",
      "Walk me through your morning routine.",
      "Explain how to play a game you like.",
      "Describe a person you admire — what they look like, how they talk, what they do.",
      "Explain something you know a lot about that most people don't.",
      "Describe what you'd pack for a weekend away, and why.",
      "Explain how you'd plan a surprise party for a friend.",
      "Describe your favourite outfit and when you wear it.",
      "Explain how to look after a plant or pet you know well.",
    ],
    followups: ["What's the trickiest part?", "How did you learn that?", "What do people usually get wrong about it?"],
  },
];

export const SCENARIOS: Scenario[] = [
  {
    id: "haircut",
    title: "Booking a haircut by phone",
    emoji: "✂️",
    partner: "a friendly salon receptionist",
    setup: "The caller wants to book a haircut appointment this week.",
    goal: "Book a haircut for this week — say what you'd like, pick a time, and give your name.",
    lines: [
      "Thanks for calling Willow Lane Salon, this is Sam. How can I help you today?",
      "Lovely. What kind of cut were you thinking of, and do you have a stylist you usually see?",
      "Okay, I've got Thursday at four or Saturday morning at ten. Which works better for you?",
      "Perfect. Can I get a name and a phone number for the booking?",
      "You're all set! Anything else I can help you with?",
      "Great, we'll see you then. Have a lovely day!",
    ],
  },
  {
    id: "takeout",
    title: "Ordering takeout",
    emoji: "🥡",
    partner: "a busy but cheerful restaurant employee taking a phone order",
    setup: "The caller is ordering food for pickup.",
    goal: "Order a meal for pickup — ask a question about the menu and confirm the time.",
    lines: [
      "Hi, Golden Lotus, is this for pickup or delivery?",
      "Sure thing. What can I get started for you?",
      "Got it. Anything to drink with that, or any sides?",
      "Okay. Any allergies or changes to the order I should know about?",
      "That'll be about twenty-five minutes. Can I get a name for the order?",
      "Thanks so much, see you soon!",
    ],
  },
  {
    id: "doctor",
    title: "Rescheduling a doctor's appointment",
    emoji: "🩺",
    partner: "a polite front-desk coordinator at a medical clinic",
    setup: "The caller needs to move an existing appointment to another day.",
    goal: "Move your appointment — explain why, find a new time, and confirm your details.",
    lines: [
      "Good morning, Riverside Clinic, how can I help?",
      "No problem at all. Can I get your name and date of birth to find the appointment?",
      "I found it. What days generally work better for you?",
      "I have next Tuesday at nine-thirty or Wednesday at two. Would either of those work?",
      "Okay, I've moved you. Is the phone number on file still the best way to reach you?",
      "Perfect, you're all set. Thanks for letting us know in advance!",
    ],
  },
  {
    id: "return",
    title: "Returning something to customer service",
    emoji: "📦",
    partner: "a helpful customer-service agent for an online shop",
    setup: "The caller wants to return an item that arrived damaged or didn't fit.",
    goal: "Explain what went wrong with your order and ask for a refund or exchange.",
    lines: [
      "Thank you for calling customer care, my name is Jordan. What can I do for you today?",
      "I'm sorry to hear that. Could you tell me a bit more about what happened with the item?",
      "Thanks for explaining. Would you prefer a refund or an exchange?",
      "I can set that up. Could I get the email address on the order?",
      "Done — you'll get a return label by email within the hour. Is there anything else?",
      "Thanks for your patience. Have a great rest of your day!",
    ],
  },
  {
    id: "cafe",
    title: "Ordering at a café",
    emoji: "☕",
    partner: "a chatty barista",
    setup: "The customer is ordering at the counter of a small café.",
    goal: "Order a drink and a snack, and make a little small talk.",
    lines: [
      "Hi there! What can I get started for you today?",
      "Good choice. What size, and any milk preference?",
      "Want anything to eat with that? The lemon cake is really good today.",
      "Is that for here or to go?",
      "Got any fun plans for the rest of the day?",
      "Here you go — enjoy, and have a lovely day!",
    ],
  },
  {
    id: "recruiter",
    title: "A recruiter's screening call",
    emoji: "📞",
    partner: "a friendly recruiter doing a short phone screen",
    setup: "The candidate applied for a job and is taking an introductory call.",
    goal: "Introduce yourself, talk about your experience and ask one question.",
    lines: [
      "Hi, thanks for making time for this call! How are you doing today?",
      "Great. To start, could you tell me a little about your background?",
      "That sounds really relevant. What made you apply for this role?",
      "What are you looking for in your next team or workplace?",
      "That's helpful. Do you have any questions for me?",
      "Thanks so much — I'll pass this along and we'll be in touch soon!",
    ],
  },
  {
    id: "neighbor",
    title: "Chatting with a new neighbour",
    emoji: "🏡",
    partner: "a warm, slightly nosy new neighbour",
    setup: "Two neighbours meet for the first time outside their homes.",
    goal: "Introduce yourself and get to know them a little.",
    lines: [
      "Oh hi! I don't think we've met yet — I just moved in next door.",
      "Nice to meet you! How long have you lived around here?",
      "What do you like most about the neighbourhood?",
      "Any tips for good places to eat nearby?",
      "We should grab a coffee sometime. What do you usually get up to on weekends?",
      "Well, it was really lovely to meet you. See you around!",
    ],
  },
];

/** Little reactions dropped in while you're talking (the "interruptions" option). */
export const INTERJECTIONS = [
  "Mm-hm.",
  "Oh, really?",
  "Wait, how come?",
  "Ha, nice.",
  "Right, right.",
  "No way!",
  "Oh wow.",
  "Yeah?",
  "Hm, interesting.",
  "Sorry — say that again?",
];

export const CUSTOM_DECK_ID = "custom";

export function shuffle<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
