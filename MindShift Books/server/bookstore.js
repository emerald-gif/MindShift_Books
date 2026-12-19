// server/bookstore.js
// The eBook store's catalog + free library: product catalog, gated PDF
// downloads, the free-ebooks (Gutendex/Project Gutenberg) system and its
// on-domain reader, book preview pages, /config, and the schema.org SEO
// endpoint. Moved out of server.js as-is — no logic changed, only
// relocated + wrapped in a Router.
//
// NOT included yet (deliberately, next pass): /api/pay, /api/verify,
// /api/orders, /api/my-orders, /api/wishlist*, /api/challenge*,
// /api/rewards* — these touch real money and account data and are being
// pulled out on their own, more carefully, once this piece is proven safe
// in production.
//
// PRODUCTS is exported because server.js (still) and the eventual
// admin.js both need it — admin's dashboard summary looks up product
// titles by id. mintDownloadToken is exported for the same reason:
// /api/orders and /api/my-orders (still in server.js) mint fresh download
// links using it.
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const fetch = require('node-fetch');
const { admin, db, PROJECT_ROOT, PAYSTACK_PUBLIC_KEY, PUBLIC_PDF_URL } = require('./shared');

const router = express.Router();

// ----------------- BOOK PREVIEW HELPERS -----------------
// One general page (server/preview-template.html) serves every book's free preview,
// the same way review.html serves every book's details page. Per-book copy
// (badge, intro, locked-section text, bullets, PDF, page limit) lives in the
// `preview` block on each product below — no per-book HTML files.
function publicPreview(p) {
  const v = p && p.preview;
  if (!v || !v.pdf) return null;
  return {
    pdf: v.pdf,
    maxPages: v.maxPages || null,
    badge: v.badge || null,
    intro: v.intro || null,
    locked: v.locked || null,
    bullets: Array.isArray(v.bullets) ? v.bullets : []
  };
}
function previewUrlFor(p) {
  return publicPreview(p) ? '/preview?id=' + encodeURIComponent(p.id) : null;
}

// ----------------- PRODUCTS (single source: edit here) -----------------
// Make sure coverPath starts with /images/... and pdfPath with files/...
// category: 'ours'     -> shown in the top "Our Books" section
// category: 'featured' -> shown in "Featured Books by Other Authors"
// author/description/genre power the Book Details page (review.html)
const PRODUCTS = {

  // ---------------- OUR BOOKS ----------------
  'the-discipline-advantage': {
    id: 'the-discipline-advantage',
    title: 'The Discipline Advantage',
    priceUSD: null,
    priceNGN: 4000,
    originalPriceNGN: 12000,
    coverPath: 'tda.jpg',
    pdfPath: 'public/files/The_Discipline_Advantage.pdf',
    // Free preview — rendered by the ONE general page (server/preview-template.html).
    // To add a preview for another book, just add a block like this.
    preview: {
      slug: "tda", // keeps the old /tda-preview URL working
      pdf: "/tda-preview.pdf",
      intro: "Read the opening chapter and see the exact system for building follow-through before you buy.",
      locked: "The rest of the book — the full system for building discipline that runs on autopilot — is waiting for you inside the full version.",
      bullets: [
        "The full system for making discipline automatic (remaining chapters)",
        "How to design your environment so the right action becomes easier",
        "How to recover after falling off without losing a month",
      ],
    },
    reviewImages: [], // no reviews yet, add later
    category: 'ours',
    author: 'MindShift Books',
    genre: 'Personal Development',
    language: 'English',
    pages: 70,
    description: `THE DISCIPLINE ADVANTAGE

Why Talented People Never Finish What They Start — And How to Build the System That Makes Discipline Automatic

You know what you need to do. You may even be talented enough to do it well.

So why do you keep starting things and not finishing them?

The Discipline Advantage challenges the idea that inconsistency is simply a lack of motivation, willpower or ambition. It argues that the real problem often lies deeper—in the systems, identity, environment and behavioural patterns that take over when the initial excitement disappears.

This book explores the Discipline Advantage Gap: the distance between what you intend to do and what you consistently follow through on.

Inside, you'll explore:

Why willpower was never designed to carry your goals
The hidden scripts influencing your follow-through
Why talented people often start everything but finish nothing
The difference between comfort discipline and real discipline
How your identity influences what you can consistently sustain
Why progress can trigger self-sabotage
How to build systems that keep you moving even when motivation disappears
How to design your environment so the right action becomes easier
How to recover after falling off and avoid turning one missed day into a lost month

This is not a hustle-culture book about waking up at 5 AM or trying harder. It is a practical framework for understanding why your plans break down—and building a system that works even on the days you don't feel like showing up.

START LESS. FINISH MORE. BUILD WHAT LASTS.`
  },

  'getting-clients-without-ads': {
    id: 'getting-clients-without-ads',
    title: 'Getting Client Without Ads',
    priceUSD: null,
    priceNGN: 5000,
    originalPriceNGN: 15000,
    coverPath: 'gcwa.jpg',
    pdfPath: 'public/files/Getting_Clients_Without_Ads.pdf',
    // Free preview — rendered by the ONE general page (server/preview-template.html).
    preview: {
      slug: "gcwa", // keeps the old /gcwa-preview URL working
      pdf: "/gcwa-preview.pdf",
      maxPages: 15, // only show the first N pages
      ogImage: "og-gcwa.jpg",
      intro: "Read the opening chapter. See exactly why this approach works before you buy.",
      locked: "The rest of the book — the exact strategies, scripts, and step-by-step system — is waiting for you inside the full version.",
      bullets: [
        "The full positioning system (Chapter 2–4)",
        "Word-for-word outreach scripts that actually get replies",
        "How to close without feeling salesy",
      ],
    },
    reviewImages: [], // no reviews yet, add later
    category: 'ours',
    author: 'MindShift Books',
    genre: 'Business & Marketing',
    language: 'English',
    pages: 100,
    description: 'You have the skill. You do the work. And yet your pipeline is either empty, unpredictable, or completely dependent on who you happen to know that month. Getting Clients Without Ads is the full client acquisition playbook for freelancers, consultants, and agency owners who are done gambling on algorithms — with six interlocking engines covering positioning, offer building, outreach, content, referrals, and closing. No paid ads. No viral moments. No luck required.'
  },

  'escape-your-environment-or-become-it': {
    id: 'escape-your-environment-or-become-it',
    title: 'Escape Your Environment Or Become It',
    priceUSD: null,
    priceNGN: 5000,
    originalPriceNGN: 15000,
    coverPath: 'escape.jpg',
    pdfPath: 'public/files/Escape_Your_Environment_Or_Become_It.pdf',
    // Free preview — rendered by the ONE general page (server/preview-template.html).
    preview: {
      slug: "escape", // keeps the old /escape-preview URL working
      pdf: "/escape-preview.pdf",
      ogImage: "og-escape.jpg",
      intro: "Read the opening chapter. See exactly why your environment matters more than your willpower — before you buy.",
      locked: "The rest of the book — the full framework for auditing and rebuilding the environment around you — is waiting for you inside the full version.",
      bullets: [
        "The full framework for auditing your environment (remaining chapters)",
        "Step-by-step exercises to identify who and what is shaping you",
        "How to deliberately engineer surroundings that pull you forward",
      ],
    },
    reviewImages: [], // no reviews yet, add later
    category: 'ours',
    author: 'MindShift Books',
    genre: 'Personal Development',
    language: 'English',
    pages: 105,
    description: `Escape Your Environment or Become It

Your Environment Is Shaping You. The Question Is: Is It Taking You Forward or Holding You Back?

You may think your lack of progress is a motivation problem. Maybe you think you need more discipline. More confidence. More willpower.

But what if the environment around you is quietly shaping your behavior, expectations, ambition, and even your perception of what is possible?

Escape Your Environment or Become It explores one of the most overlooked forces behind personal growth: the environment you live in.

Your friends. Your family dynamics. Your workplace. Your information diet. Your routines. Your physical surroundings. The expectations you have gradually accepted as normal.

Over time, these forces can either expand your capacity—or quietly shrink your vision of what you can become.

The Question This Book Forces You to Ask

Is your environment difficult because it is helping you grow—or limiting because it is preventing you from growing?

Not every uncomfortable environment is bad. A demanding job can develop you. A competitive environment can sharpen you. A difficult challenge can increase your capacity.

But a limiting environment is different. It doesn't simply challenge you. It narrows what you believe is possible.

Inside This Book, You'll Discover

How your environment influences your ambition, behavior, and expectations.
How to distinguish a difficult environment from a genuinely limiting environment.
The five major environmental forces that can shape your trajectory.
How the people around you can either expand or contract your belief in your own capability.
Why changing your environment can sometimes produce more progress than simply trying harder.
How scarcity, stress, and instability can consume the mental bandwidth needed to plan and build a better future.
How to diagnose exactly what in your environment is holding you back.
How to create an environment change map instead of making impulsive decisions.
How to leave a limiting environment without necessarily abandoning the relationships that genuinely matter.

You Will Also Learn How to Build Yourself From the Inside

Changing your environment isn't enough if you haven't developed the internal capacity to operate differently.

The book examines self-efficacy—your belief in your ability to successfully perform and handle challenging tasks—and explains how it can be deliberately strengthened through mastery experiences, observing others, credible encouragement, and managing the physiological response to challenging situations.

This Book Is For You If...

You constantly feel like:
You're capable of more than your current circumstances allow.
The people around you don't understand the direction you're trying to go.
Your surroundings have started to feel smaller than your ambitions.
You're repeatedly returning to the same patterns despite wanting to change.
You're working hard but your environment keeps consuming your energy.
You aren't sure whether you need more discipline—or a different environment.
You want to change your circumstances without losing yourself in the process.

The Real Cost of Staying

A limiting environment doesn't only take away opportunities. It can consume the attention, energy, and cognitive bandwidth required to recognize and pursue those opportunities.

And the longer you remain surrounded by the same expectations, limitations, and patterns, the easier it can become to mistake them for reality.

You don't just live in an environment. Eventually, you can start becoming it.

From Diagnosis to Escape

This book doesn't simply tell you to "leave." It gives you a framework for understanding what is actually holding you back, identifying the highest-leverage change, and deliberately constructing an environment that supports the person you are trying to become.

Understand Your Environment. Change What Limits You. Become Who You Were Capable of Becoming.`
  },

  'the-money-mindset-gap': {
    id: 'the-money-mindset-gap',
    title: 'The Money Mindset Gap',
    priceUSD: null,
    priceNGN: 4000,
    originalPriceNGN: 12000,
    coverPath: 'mmg.jpg',
    pdfPath: 'public/files/The_Money_Mindset_Gap.pdf',
    // Free preview — rendered by the ONE general page (server/preview-template.html).
    preview: {
      slug: "mmg", // keeps the old /mmg-preview URL working
      pdf: "/mmg-preview.pdf",
      intro: "Read the opening chapter and see the money mindset framework for yourself before you buy.",
      locked: "The rest of the book — the full framework for closing your own money mindset gap — is waiting for you inside the full version.",
      bullets: [
        "The full framework for closing your money mindset gap (remaining chapters)",
        "Step-by-step exercises to identify your own money blocks",
        "How to rebuild the beliefs that shape your financial decisions",
      ],
    },
    reviewImages: [], // no reviews yet, add later
    category: 'ours',
    author: 'MindShift Books',
    genre: 'Personal Finance',
    language: 'English',
    pages: 70,
    description: `The Money Mindset Gap

Why Skilled People Stay Broke — And How to Finally Get Paid What You Are Worth

You work hard. You have the skills. You deliver real results.

So why does your income still feel disconnected from your ability?

The Money Mindset Gap explores the hidden psychological gap between what your work is actually worth and what you consistently allow yourself to earn.

This isn't another "work harder," "get rich quick," or "just charge more" book. It goes beneath the surface to examine the beliefs, money scripts, fear, identity, and habits that can quietly keep skilled professionals underpaid.

What You'll Discover

Inside the book, you'll learn how to:

Identify the beliefs about money and worth that may have been installed long before your career began.
Recognize the money scripts influencing your pricing and financial decisions without your conscious permission.
Understand why highly skilled people consistently undercharge.
Distinguish between fear pricing and value pricing.
Stop treating rejection as a reason to immediately lower your price.
Understand how scarcity thinking can create the financial instability it is trying to prevent.
Recognize the connection between self-image and your income ceiling.
Build greater confidence around pricing and negotiation.
Create a stronger financial architecture for independent earning.
Develop a long-term approach to building genuine financial independence.

The Problem Isn't Always Your Skill

One of the book's central ideas is simple:

Being better at what you do does not automatically mean you will earn more.

Two people can have comparable skills and produce comparable results while charging dramatically different prices. The difference can come down to how they perceive their value, communicate it, and respond when their price is challenged.

You may recognize yourself in the patterns:

You know you should charge more—but hesitate when it's time to say the number.

A client pushes back—and you discount before understanding why.

Your income reaches a certain level—and somehow keeps returning there.

You keep improving your skills, but your income doesn't seem to move with them.

These aren't necessarily signs that you need another qualification.

They may be signs that there is a Money Mindset Gap.

A Practical Journey From Diagnosis to Change

The book takes you through three stages:

1. The Diagnosis

Understand where your money beliefs came from and how they influence your decisions.

You'll explore the Worth Wound, Money Scripts, Undercharging Trap, and Humility Lie.

2. The Psychology

Understand the mechanisms that keep the gap in place.

You'll examine the Permission Problem, Fear Pricing vs Value Pricing, Scarcity Loop, and the relationship between Identity and Income.

3. Closing the Gap

Move from awareness into practical action.

You'll work through worth assessment, pricing confidence, negotiation, financial architecture, and the long game of building wealth independently.

This Book Is For You If...

You're a freelancer, consultant, creative, professional, entrepreneur, specialist, or independent service provider who:

Knows you're capable of more but isn't earning accordingly.
Struggles to confidently communicate your rates.
Frequently discounts when clients push back.
Feels uncomfortable charging premium prices.
Keeps taking low-paying work because saying no feels risky.
Wants to earn more without compromising the quality or purpose of their work.
Is ready to examine the beliefs behind their financial decisions.

The Shift

The goal isn't simply to convince you to charge more.

It is to help you understand why you charge what you charge, where that number came from, and what needs to change for your financial reality to better reflect the value you create.

Because the problem isn't always that you need to become more valuable.

Sometimes, you need to stop undervaluing the value you already create.

Know Your Worth. Charge Your Worth. Keep Your Worth.`
  },

  'broke-confused-and-trying': {
    id: 'broke-confused-and-trying',
    title: 'Broke, Confused & Trying',
    priceUSD: null,
    priceNGN: 1000,
    originalPriceNGN: 2000,
    coverPath: 'bct.jpg',
    pdfPath: 'public/files/Broke_Confused_Trying.pdf',
    // Free preview — rendered by the ONE general page (server/preview-template.html).
    preview: {
      slug: "bct", // keeps the old /bct-preview URL working
      pdf: "/bct-preview.pdf",
      intro: "Read the opening chapter and see the goal + deadline + plan + action formula for yourself before you buy.",
      locked: "The remaining 9 situations — and the full goal + deadline + plan + action formula applied to each one — are waiting for you inside the full version.",
      bullets: [
        "9 more real situations — JAMB Brain vs Life Brain, Japa or Stay, Broke But Building, and more",
        "The full goal + deadline + plan + action formula applied to each one",
        "How to take the smallest useful first step on your own goals",
      ],
    },
    reviewImages: [],
    category: 'ours',
    author: 'MindShift Books',
    genre: 'Personal Development',
    language: 'English',
    pages: 60,
    description: `BROKE, CONFUSED & TRYING

10 Real Situations Where You Have No Idea What To Do Next — And a Simple Formula to Get Moving Anyway

You're not lazy. You're not lost. You're just standing in one of those moments where the next step isn't obvious, and everyone around you seems to have theirs figured out.

JAMB Brain vs Life Brain. Japa or Stay. Broke But Building. The exam that decides nothing and everything. The relationship you can't tell if you should leave. The job offer that pays less than your worth but teaches you more than your pride can admit.

Broke, Confused & Trying takes ten of the most common situations young Nigerians actually get stuck in, and applies one simple formula to each: Goal. Deadline. Plan. Action.

No vague motivation. No "just believe in yourself." Just a repeatable way to turn "I have no idea what to do" into a next step you can actually take today.

Inside, you'll work through:

The goal + deadline + plan + action formula, explained once and then applied ten times so it actually sticks
JAMB Brain vs Life Brain — why the thinking that got you through school breaks down the moment school ends
Japa or Stay — how to make the decision without pretending it's simple
Broke But Building — what to actually do with ambition when the money isn't there yet
Seven more real situations pulled straight from what young people are genuinely stuck on right now

This isn't a book about becoming a different person. It's about getting unstuck in the specific situation you're in right now — with a plan you can start on before you finish reading.

BROKE. CONFUSED. STILL TRYING. THAT'S ENOUGH TO START.`
  },

  'when-god-feels-silent': {
    id: 'when-god-feels-silent',
    title: 'When God Feels Silent',
    priceUSD: null,
    priceNGN: 1500,
    originalPriceNGN: 2000,
    coverPath: 'wgfs.jpg',
    pdfPath: 'public/files/When_God_Feels_Silent.pdf',
    // Free preview — rendered by the ONE general page (server/preview-template.html).
    preview: {
      slug: "wgfs", // keeps the old /wgfs-preview URL working
      pdf: "/wgfs-preview.pdf",
      badge: "📖 Free Preview — Preface & Chapters 1–2",
      intro: "Read the Preface, Chapter 1, and the start of Chapter 2 — a companion for the seasons when prayer feels like it's hitting a ceiling.",
      locked: "Chapters 3–8, Final Words, and the full Appendix of verses for hard days are waiting for you inside the complete book.",
      bullets: [
        "6 more chapters — doubt, waiting, comparison, and what silence is not",
        "Final Words, plus four small practices for staying in a season with no end date",
        "A one-page appendix of verses for hard days",
      ],
    },
    reviewImages: [], // no reviews yet, add later
    category: 'ours',
    author: 'MindShift Books',
    genre: 'Faith & Spirituality',
    language: 'English',
    pages: 24,
    description: `WHEN GOD FEELS SILENT

A Companion For The Seasons When Prayer Hits The Ceiling And Heaven Feels Far

There is a specific kind of pain that doesn't come from what God has said, but from what He hasn't. You prayed. You waited. And then — nothing. No verse that leapt off the page. No word from a friend that felt like it was meant for you. Just the quiet.

When God Feels Silent will not try to explain your particular silence away. It isn't a formula, and this ache doesn't resolve in five steps. What it offers instead is company — Scripture's own record of people who waited, grieved, doubted, and stayed anyway — and a handful of small, honest practices for staying close to God in a season that doesn't come with a finish line.

Each chapter follows the same shape: a real ache named plainly, a table clearing away common misunderstandings, a story from Scripture worth sitting with, a short reflection, and a small close — one verse, one prayer — for today specifically, not for the whole season at once.

Inside, you'll sit with:

When Heaven Feels Quiet — the difference between God's absence and God's silence
The Grief That Doesn't Explain Itself — why not every loss resolves into a tidy lesson
The Prayer That Never Got An Answer — what to do with a prayer that's been open for years
When Doubt Feels Like Betrayal — the difference between doubt and unbelief
The Company Of The Waiting — David, Hannah, and Joseph's long, undocumented seasons of waiting
Comparing Your Silence To Someone Else's Noise — what a public testimony usually leaves out
What Silence Is Not — clearing away punishment, abandonment, and disqualification
Learning To Stay — four small, repeatable practices for a season with no end date

Plus a one-page appendix of verses for hard days, so you always have somewhere to turn without hunting through chapters.

This Book Is For You If...

You're in a season where prayer feels like it's hitting a ceiling.
Grief hasn't resolved into anything tidy.
Doubt has started to feel like betrayal.
God — who used to feel close — has started to feel quiet.

This isn't a book about making the silence make sense today. You are not asked to resolve it. You are only asked to stay while it lasts.

YOU ARE NOT ALONE IN THE QUIET.`
  },

  'becoming-a-social-media-manager': {
    id: 'becoming-a-social-media-manager',
    title: 'Becoming a Social Media Manager',
    priceUSD: null,
    priceNGN: 5000,          // launch price for now
    originalPriceNGN: 15000, // regular price
    coverPath: 'bsm.jpg',
    pdfPath: 'public/files/Becoming_a_Social_Media_Manager.pdf',
    // Free preview — rendered by the ONE general page (server/preview-template.html).
    preview: {
      slug: "bsm", // /bsm-preview
      pdf: "/bsm-preview.pdf",
      intro: "Read the Preface and start of the Introduction. See how this roadmap takes you from zero experience to your first paying client before you buy.",
      locked: "All 13 chapters, the worksheets, the outreach scripts, the pricing and contract guidance, and the full Ninety-Day plan are waiting for you inside the complete book.",
      bullets: [
        "Part One: what a social media manager actually does, and the platforms and algorithms behind the work",
        "Part Two: content strategy, hooks and captions, your toolkit, community management, and analytics reporting",
        "Part Three: build a portfolio with zero experience, find your first clients, price your packages, and run the work",
      ],
    },
    reviewImages: [], // no reviews yet, add later
    category: 'ours',
    author: 'MindShift Books',
    genre: 'Career, Leadership & Entrepreneurship', // exact platform category (article-categories.js CAREER)
    language: 'English',
    pages: 48,
    description: `BECOMING A SOCIAL MEDIA MANAGER

Your Beginner Roadmap From Zero Experience To Your First Paying Client — The Skills, The Systems, And The Steps For Building A Career Managing Social Media

Somewhere right now, a business owner is posting on Instagram at eleven at night because nobody else on the team knows how. Somewhere else, a student or job-seeker is scrolling the same platforms for hours, quietly wondering how to turn that familiarity into income. This book connects those two people.

You do not need a degree, a big following, or a budget. You need a learnable set of skills, a reliable set of systems, and visible proof that you can do the work. Becoming a Social Media Manager puts those in the right order: the foundation first, then the craft, then the career.

Inside, you will work through three parts:

PART ONE: THE FOUNDATION — what a social media manager actually does beyond posting, the mindset and skills that matter, how the main platforms differ, and how attention and algorithms really work.

PART TWO: THE CRAFT — content strategy and pillars, hooks, captions and formats that get noticed, a toolkit of free and affordable tools, community management, and analytics reporting you can explain to a client.

PART THREE: THE CAREER — building a portfolio with zero experience, finding your first clients and knowing what to say, pricing, packages and contracts, and running the work so clients stay.

Plus a Ninety-Day action plan and an appendix of worksheets, scripts and reference tools, so every template is in one place.

Every chapter ends with a short written exercise. By the end of Part Three you will have a content strategy, sample work for your portfolio, a pricing sheet, and outreach messages ready to send.

This Book Is For You If...

You want a remote-friendly digital skill you can start part-time.
You are a student, graduate or job-seeker with no client experience yet.
You have been told to just start posting and want an actual roadmap.
You want to get paid for outcomes, not for posting.

This is a working manual, not a guarantee of income or a shortcut to going viral. It teaches the principles that outlast platform features.

LEARN THE SKILL. BUILD THE PROOF. GET PAID.`
  },

  // ---------------- FEATURED BOOKS BY OTHER AUTHORS ----------------
  'mindshift-101': {
    id: 'mindshift-101',
    title: 'The Psychology of Persuasion',
    coverPath: 'The psychology of persuasion.jpg',
    externalUrl: 'https://www.amazon.com/s?k=influence+robert+cialdini',
    category: 'featured',
    author: 'Robert B. Cialdini',
    genre: 'Psychology',
    language: 'English',
    description: 'A landmark look at the psychological triggers — reciprocity, social proof, authority, and more — that quietly drive people to say yes, and how those triggers show up (and get used) in everyday persuasion.'
  },

  'mindshift-advanced': {
    id: 'mindshift-advanced',
    title: 'The Psychology Of Money',
    coverPath: 'The psychology of money.jpg',
    externalUrl: 'https://www.amazon.com/s?k=psychology+of+money+morgan+housel',
    category: 'featured',
    author: 'Morgan Housel',
    genre: 'Personal Finance',
    language: 'English',
    description: 'Makes the case that financial success is driven less by what you know and more by how you behave — using short, story-driven chapters to unpack the emotional side of saving, investing, and building wealth.'
  },

  'Games People Play': {
    id: 'Games People Play',
    title: 'Games People Play',
    coverPath: 'Games people play.jpg',
    externalUrl: 'https://www.amazon.com/s?k=games+people+play+eric+berne',
    category: 'featured',
    author: 'Eric Berne',
    genre: 'Psychology',
    language: 'English',
    description: 'A foundational work in transactional analysis that maps out the hidden social "games" and manipulative patterns people unconsciously play out in relationships, work, and everyday conversation.'
  },

  'Think And Grow Rich': {
    id: 'Think And Grow Rich',
    title: 'Think And Grow Rich',
    coverPath: 'Think and grow rich.jpg',
    externalUrl: 'https://www.amazon.com/s?k=think+and+grow+rich+napoleon+hill',
    category: 'featured',
    author: 'Napoleon Hill',
    genre: 'Personal Finance',
    language: 'English',
    description: 'One of the best-selling personal development books ever written, distilling interviews with self-made millionaires into core principles — desire, faith, persistence — for building wealth and achieving goals.'
  },

  'Rich Dad Poor Dad': {
    id: 'Rich Dad Poor Dad',
    title: 'Rich Dad Poor Dad',
    coverPath: 'Rich dad poor dad.jpg',
    externalUrl: 'https://www.amazon.com/s?k=rich+dad+poor+dad+kiyosaki',
    category: 'featured',
    author: 'Robert T. Kiyosaki',
    genre: 'Personal Finance',
    language: 'English',
    description: 'Contrasts two very different mindsets about money — drawn from the author\'s two father figures — to challenge conventional ideas about jobs, assets, and financial education.'
  },

  'Read People Like A Book': {
    id: 'Read People Like A Book',
    title: 'Read People Like A Book',
    coverPath: 'Read people like a book.jpg',
    externalUrl: 'https://www.amazon.com/s?k=read+people+like+a+book+patrick+king',
    category: 'featured',
    author: 'Patrick King',
    genre: 'Psychology',
    language: 'English',
    description: 'A practical guide to reading body language, speech patterns, and behavioral cues so you can better understand what people are really thinking and feeling beneath the surface.'
  },

  'The Art Of Seduction': {
    id: 'The Art Of Seduction',
    title: 'The Art Of Seduction',
    coverPath: 'The art of seduction.jpg',
    externalUrl: 'https://www.amazon.com/s?k=art+of+seduction+robert+greene',
    category: 'featured',
    author: 'Robert Greene',
    genre: 'Psychology',
    language: 'English',
    description: 'Examines the strategies and archetypes history\'s great seducers have used to attract and influence others, framed as a study of psychology and persuasion rather than just romance.'
  },

  'Atomic Habit': {
    id: 'Atomic Habit',
    title: 'Atomic Habit',
    coverPath: 'Atomic habit.jpg',
    externalUrl: 'https://www.amazon.com/s?k=atomic+habits+james+clear',
    category: 'featured',
    author: 'James Clear',
    genre: 'Self-Help & Productivity',
    language: 'English',
    description: 'A practical framework for building good habits and breaking bad ones, built on the idea that small, 1% improvements compound into remarkable results over time.'
  },

  'The Laws Of Human Nature': {
    id: 'The Laws Of Human Nature',
    title: 'The Laws Of Human Nature',
    coverPath: 'The laws of human nature.jpg',
    externalUrl: 'https://www.amazon.com/s?k=laws+of+human+nature+robert+greene',
    category: 'featured',
    author: 'Robert Greene',
    genre: 'Psychology',
    language: 'English',
    description: 'A deep dive into the recurring patterns of human behavior — envy, narcissism, denial, and more — written to help readers understand themselves and others more clearly.'
  }

  // add more products here (only change server.js)
};
// -----------------------------------------------------------------------

// ── Self-contained download tokens ─────────────────────────────────────────
// The productId is encoded inside the token itself (base64url), so /dl/ can
// validate and serve the file without any Firestore lookup.
// Security: tokens are HMAC-signed with DOWNLOAD_SECRET — impossible to forge
// without the secret. Tokens never expire so legitimate buyers can re-download
// any time. The secret must be set as a Render env var so it survives restarts.
const DOWNLOAD_SECRET = process.env.DOWNLOAD_SECRET || (() => {
  const s = require('crypto').randomBytes(32).toString('hex');
  console.warn('DOWNLOAD_SECRET not set — using ephemeral secret. Set this env var on Render or download links will break on restart.');
  return s;
})();

function mintDownloadToken(productId) {
  const rand = crypto.randomBytes(16).toString('hex');
  const payload = `${productId}|${rand}`;
  const sig = crypto.createHmac('sha256', DOWNLOAD_SECRET).update(payload).digest('hex').slice(0, 32);
  return Buffer.from(`${payload}|${sig}`).toString('base64url');
}

function validateDownloadToken(token) {
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const lastPipe = decoded.lastIndexOf('|');
    const secondLastPipe = decoded.lastIndexOf('|', lastPipe - 1);
    if (lastPipe === -1 || secondLastPipe === -1) return null;
    const productId = decoded.slice(0, secondLastPipe);
    const rand = decoded.slice(secondLastPipe + 1, lastPipe);
    const givenSig = decoded.slice(lastPipe + 1);
    if (!productId || !rand || givenSig.length !== 32) return null;
    const expected = crypto.createHmac('sha256', DOWNLOAD_SECRET)
      .update(`${productId}|${rand}`)
      .digest('hex').slice(0, 32);
    if (!crypto.timingSafeEqual(Buffer.from(givenSig, 'hex'), Buffer.from(expected, 'hex'))) return null;
    return productId;
  } catch { return null; }
}

// Gated PDF download endpoint
router.get('/dl/:token', (req, res) => {
  const productId = validateDownloadToken(req.params.token);
  if (!productId) {
    return res.status(403).type('text/plain').send('Invalid download link. Go to My Orders to get a fresh one.');
  }
  const product = PRODUCTS[productId];
  if (!product || !product.pdfPath) {
    return res.status(404).type('text/plain').send('File not found.');
  }
  const filePath = path.join(PROJECT_ROOT, product.pdfPath);
  // Check the file exists before setting headers — prevents ERR_INVALID_RESPONSE
  const fs = require('fs');
  if (!fs.existsSync(filePath)) {
    console.error('PDF not found on disk:', filePath);
    return res.status(500).type('text/plain').send('File unavailable. Please contact support.');
  }
  // First-party analytics: log the download, fire-and-forget (never blocks the file).
  if (db) {
    db.collection('events').add({
      type: 'download',
      productId,
      createdAt: admin.firestore.Timestamp.now()
    }).catch(() => null);
  }
  res.setHeader('Content-Disposition', `attachment; filename="${path.basename(product.pdfPath)}"`);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Cache-Control', 'no-store');
  return res.sendFile(filePath, { root: '/' }, err => {
    if (err && !res.headersSent) {
      console.error('sendFile error:', err.message);
      res.status(500).type('text/plain').send('Could not serve file.');
    }
  });
});

function derivePublicUrl(req) {
  if (process.env.PUBLIC_URL && process.env.PUBLIC_URL.trim()) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.get('host');
  return `${proto}://${host}`;
}

// Covers go through the on-the-fly image optimizer (server/img-optimizer.js): any cover — including books added later — is
// resized + compressed the first time it's requested and cached. Nothing to generate by hand.
function coverVariants(p){
  if(p && p.coverUrl && !p.coverPath) return { coverSm: p.coverUrl, coverMd: p.coverUrl };   // author books: Cloudinary URL
  if(!p || !p.coverPath) return {};
  const src = '/' + String(p.coverPath).replace(/^\/+/, '');
  const u = w => '/_img?src=' + encodeURIComponent(src) + '&w=' + w;
  return { coverSm: u(360), coverMd: u(720) };
}

// Return minimal product info to clients (no pdfPath)
router.get('/api/products', (req, res) => {
  try {
    const out = Object.values(PRODUCTS).map(p => ({
      id: p.id,
      title: p.title,
      priceUSD: p.priceUSD || null,
      priceNGN: p.priceNGN || null,
      isFree: !!p.isFree,
      originalPriceNGN: p.originalPriceNGN || null,
      cover: p.coverPath || p.coverUrl || null,
      ...coverVariants(p),
      reviewImages: p.reviewImages || [],
      previewUrl: previewUrlFor(p),
      hasPdf: !!(p.pdfPath || p.authorFile),
      category: p.category || 'featured',
      author: p.author || null,
      genre: p.genre || null,
      keywords: p.keywords || [],
      source: p.source || null,
      discountPercent: p.discountPercent || null,
      discountEndsAt: p.discountEndsAt || null,
      trendingScore: p.trendingScore || 0,
      trendingRank: p.trendingRank || null,
      publishedAt: p.publishedAt || null,
      isNew: !!(p.publishedAt && Date.now() - p.publishedAt < 30 * 86400000),
      language: p.language || 'English',
      pages: p.pages || null,
      externalUrl: p.externalUrl || null,
      shortCode: shortCodeFor(p.id)
    }));
    return res.json({ products: out });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Could not load products' });
  }
});

// Single product (for review page)
router.get('/api/product/:id', (req, res) => {
  try {
    const pid = resolveBookCode(req.params.id) || req.params.id;
    const p = PRODUCTS[pid];
    if (!p) return res.status(404).json({ error: 'Product not found' });
    const out = {
      id: p.id,
      title: p.title,
      priceUSD: p.priceUSD || null,
      priceNGN: p.priceNGN || null,
      isFree: !!p.isFree,
      originalPriceNGN: p.originalPriceNGN || null,
      cover: p.coverPath || p.coverUrl || null,
      ...coverVariants(p),
      reviewImages: p.reviewImages || [],
      previewUrl: previewUrlFor(p),
      hasPdf: !!(p.pdfPath || p.authorFile),
      category: p.category || 'featured',
      author: (p.authorProfile && p.authorProfile.name) || p.author || null,
      authorProfile: p.authorProfile || null,
      genre: p.genre || null,
      language: p.language || 'English',
      pages: p.pages || null,
      description: p.description || null,
      preview: publicPreview(p),
      externalUrl: p.externalUrl || null,
      source: p.source || null,
      discountPercent: p.discountPercent || null,
      discountEndsAt: p.discountEndsAt || null,
      shortCode: shortCodeFor(p.id)
    };
    return res.json({ product: out });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
});

// ---------------- FREE EBOOKS (curated Project Gutenberg catalog) ----------------
// Real, actually-free public-domain books shown in our own UI, curated to
// MindShift's niche (mindset, money, productivity, purpose...) instead of a
// general-purpose library. We never host the files — /read/:id fetches the
// book from gutenberg.org server-side and caches it on our own disk.
//
// The catalog itself is a static JSON file (data/free-ebooks-catalog.json)
// generated OFF Render by scripts/sync-free-ebooks.js. Render's outbound IPs
// get a Cloudflare 403 from gutendex.com, so the server never calls
// Gutendex at all — it just reads the JSON at boot and filters it in memory.
const FREE_EBOOK_CATEGORIES = [
  { slug: 'all',           label: 'All',           code: null },
  { slug: 'mindset',       label: 'Mindset',       code: 'MINDSET' },
  { slug: 'money',         label: 'Money',         code: 'MONEY' },
  { slug: 'productivity',  label: 'Productivity',  code: 'PRODUCTIVITY' },
  { slug: 'relationships', label: 'Relationships', code: 'RELATIONSHIPS' },
  { slug: 'health',        label: 'Health',        code: 'HEALTH' },
  { slug: 'career',        label: 'Career',        code: 'CAREER' },
  { slug: 'education',     label: 'Education',     code: 'EDUCATION' },
  { slug: 'purpose',       label: 'Purpose',       code: 'PURPOSE' },
  { slug: 'reflective',    label: 'Reflective',    code: 'REFLECTIVE' },
  { slug: 'fiction',       label: 'Fiction',       code: 'FICTION' }
];
const CAT_LABEL_BY_CODE = FREE_EBOOK_CATEGORIES.reduce((m, c) => { if (c.code) m[c.code] = c.label; return m; }, {});

const FREE_CATALOG_PATH = path.join(PROJECT_ROOT, 'data', 'free-ebooks-catalog.json');
const FREE_PAGE_SIZE = 20;

// Only used if the catalog JSON hasn't been generated/deployed yet, so the
// page still shows something real instead of an empty state.
const FALLBACK_BOOKS = [
  { id: 4507,  title: 'As a Man Thinketh',                      author: 'James Allen',          cats: ['MINDSET', 'PURPOSE'],            downloads: 8 },
  { id: 59844, title: 'The Science of Getting Rich',            author: 'Wallace D. Wattles',   cats: ['MONEY', 'MINDSET'],              downloads: 7 },
  { id: 34258, title: 'Acres of Diamonds',                      author: 'Russell H. Conwell',   cats: ['MONEY', 'CAREER'],               downloads: 6 },
  { id: 132,   title: 'The Art of War',                         author: 'Sun Tzu',              cats: ['CAREER', 'PRODUCTIVITY'],        downloads: 5 },
  { id: 1232,  title: 'The Prince',                             author: 'Niccolò Machiavelli',  cats: ['CAREER'],                        downloads: 4 },
  { id: 2680,  title: 'Meditations',                            author: 'Marcus Aurelius',      cats: ['PURPOSE', 'REFLECTIVE'],         downloads: 3 },
  { id: 205,   title: 'Walden',                                 author: 'Henry David Thoreau',  cats: ['REFLECTIVE', 'PURPOSE'],         downloads: 2 },
  { id: 148,   title: 'The Autobiography of Benjamin Franklin', author: 'Benjamin Franklin',    cats: ['MONEY', 'PRODUCTIVITY'],         downloads: 1 }
];

function gutenbergCoverUrl(id) {
  // Served by our own /api/free-ebook-cover/:id (fetched once, cached on disk)
  // instead of hotlinking gutenberg.org from every visitor's browser.
  return `/api/free-ebook-cover/${id}`;
}

function normalizeCatalogBook(e) {
  const cats = Array.isArray(e.cats) ? e.cats : [];
  const subjects = Array.isArray(e.subjects) ? e.subjects : [];
  return {
    id: e.id,
    title: e.title || 'Untitled',
    authors: [e.author || 'Unknown Author'],
    author: e.author || 'Unknown Author',
    description: subjects.length ? `Subjects: ${subjects.slice(0, 6).join(', ')}` : '',
    cover: gutenbergCoverUrl(e.id),
    categories: subjects.slice(0, 3),
    cats,
    tag: cats.length ? (CAT_LABEL_BY_CODE[cats[0]] || '') : '',
    language: 'en',
    pageCount: null,
    publishedDate: null,
    downloadCount: e.downloads || 0,
    readLink: `/read/${e.id}`,
    _search: `${e.title || ''} ${e.author || ''} ${subjects.join(' ')}`.toLowerCase()
  };
}

let freeCatalog = [];
function loadFreeCatalog() {
  try {
    const raw = JSON.parse(fs.readFileSync(FREE_CATALOG_PATH, 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.books;
    if (!Array.isArray(list) || !list.length) throw new Error('catalog is empty');
    freeCatalog = list.filter(b => b && b.id && b.title).map(normalizeCatalogBook);
    console.log(`[free-ebooks] loaded ${freeCatalog.length} books from catalog`);
  } catch (e) {
    freeCatalog = FALLBACK_BOOKS.map(normalizeCatalogBook);
    console.warn(`[free-ebooks] catalog not available (${e && e.message ? e.message : e}) — using built-in fallback list. Run scripts/sync-free-ebooks.js and commit data/free-ebooks-catalog.json.`);
  }
  freeCatalog.sort((a, b) => b.downloadCount - a.downloadCount);
}
loadFreeCatalog();

function publicBook(b) {
  const { _search, ...rest } = b;
  return rest;
}

// Browser-like headers — Gutenberg (and Cloudflare in front of mirrors) reject
// obviously-bot requests, so look like a normal browser.
const GUT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,text/plain,image/*;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9'
};

async function fetchWithTimeout(url, ms, asBuffer) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const resp = await fetch(url, { headers: GUT_HEADERS, signal: ctrl.signal, redirect: 'follow' });
    if (!resp.ok) { console.warn(`[free-ebooks] ${resp.status} from ${url}`); return null; }
    return asBuffer ? await resp.buffer() : await resp.text();
  } catch (e) {
    console.warn(`[free-ebooks] fetch failed for ${url}: ${e && e.message ? e.message : e}`);
    return null;
  } finally { clearTimeout(t); }
}

// Fetches a book's file from gutenberg.org (and its mirror host) — tries several
// URL patterns and logs the status of each so Render logs show the real cause.
async function fetchGutenbergTextDirect(id) {
  const candidates = [
    `https://www.gutenberg.org/cache/epub/${id}/pg${id}-images.html`,
    `https://www.gutenberg.org/cache/epub/${id}/pg${id}.html`,
    `https://www.gutenberg.org/files/${id}/${id}-h/${id}-h.htm`,
    `https://www.gutenberg.org/cache/epub/${id}/pg${id}.txt`,
    `https://www.gutenberg.org/ebooks/${id}.txt.utf-8`,
    `https://gutenberg.pglaf.org/cache/epub/${id}/pg${id}-images.html`,
    `https://gutenberg.pglaf.org/cache/epub/${id}/pg${id}.txt`
  ];
  for (const url of candidates) {
    const text = await fetchWithTimeout(url, 20000, false);
    if (text && text.length > 500) return { url, text, isHtml: /\.html?$/.test(url) };
  }
  return null;
}

// Cover images: fetched once from Gutenberg, cached on our disk, served from us.
const COVER_CACHE_DIR = path.join(PROJECT_ROOT, 'cache', 'gutenberg-covers');
router.get('/api/free-ebook-cover/:id', async (req, res) => {
  const id = req.params.id.replace(/[^0-9]/g, '');
  if (!id) return res.status(400).end();
  const file = path.join(COVER_CACHE_DIR, `${id}.jpg`);
  try {
    if (fs.existsSync(file)) {
      res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800' });
      return fs.createReadStream(file).pipe(res);
    }
    const urls = [
      `https://www.gutenberg.org/cache/epub/${id}/pg${id}.cover.medium.jpg`,
      `https://www.gutenberg.org/cache/epub/${id}/pg${id}.cover.small.jpg`,
      `https://gutenberg.pglaf.org/cache/epub/${id}/pg${id}.cover.medium.jpg`
    ];
    for (const u of urls) {
      const buf = await fetchWithTimeout(u, 12000, true);
      if (buf && buf.length > 500) {
        try { fs.mkdirSync(COVER_CACHE_DIR, { recursive: true }); fs.writeFile(file, buf, () => {}); } catch (e) { /* cache is best-effort */ }
        res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800' });
        return res.send(buf);
      }
    }
    // 404 -> the page's onerror shows the branded gradient cover with the title
    res.status(404).end();
  } catch (e) {
    res.status(404).end();
  }
});

router.get('/api/free-ebook-categories', (req, res) => {
  // Only list categories that actually have books, so no chip leads to an empty page.
  const counts = {};
  freeCatalog.forEach(b => b.cats.forEach(c => { counts[c] = (counts[c] || 0) + 1; }));
  const cats = FREE_EBOOK_CATEGORIES
    .filter(c => !c.code || counts[c.code])
    .map(c => ({ slug: c.slug, label: c.label, code: c.code, count: c.code ? counts[c.code] : freeCatalog.length }));
  res.json({ categories: cats });
});

// List/browse — one category (or a free-text search) at a time, paginated
// via startIndex. Everything is served from the in-memory catalog.
router.get('/api/free-ebooks', (req, res) => {
  const slug = (req.query.category || 'all').toString();
  const q = (req.query.q || '').toString().trim().toLowerCase();
  const startIndex = Math.max(0, parseInt(req.query.startIndex, 10) || 0);

  let pool = freeCatalog;
  if (q) {
    const tokens = q.split(/\s+/).filter(Boolean);
    pool = pool.filter(b => tokens.every(t => b._search.includes(t)));
  } else if (slug !== 'all') {
    const cat = FREE_EBOOK_CATEGORIES.find(c => c.slug === slug);
    if (cat && cat.code) pool = pool.filter(b => b.cats.includes(cat.code));
  }

  const total = pool.length;
  // The homepage / bookstore "Free eBooks" swipers rotate through
  // startIndex by hour — wrap so a small catalog never returns an empty shelf.
  let from = startIndex;
  if (!q && slug === 'all' && total && from >= total) from = (Math.floor(from / FREE_PAGE_SIZE) * FREE_PAGE_SIZE) % total;
  const items = pool.slice(from, from + FREE_PAGE_SIZE).map(publicBook);
  res.json({ items, totalItems: total });
});

// Whole catalog in one small response — the page groups it into banner /
// shelves / filters client-side, so category taps are instant (no per-tap fetch).
router.get('/api/free-ebooks-all', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ books: freeCatalog.map(publicBook), totalItems: freeCatalog.length });
});

// Single-book detail — used by the book detail drawer.
router.get('/api/free-ebooks/:id', (req, res) => {
  const id = Number(req.params.id);
  const book = freeCatalog.find(b => b.id === id);
  if (!book) return res.status(404).json({ error: 'Book not found' });
  res.json({ book: publicBook(book) });
});

// ---------------- FREE EBOOKS — on-domain reader (/read/:id) ----------------
// Opens the actual book at mindshiftbooks.shop/read/:id, never
// gutenberg.org, by fetching Gutenberg's file server-side and caching it to
// local disk on first request. Every request after that is served straight
// off our own disk — fast, and doesn't hammer Gutenberg's free servers.
// Downloads: /download/:id serves the same book as an .epub (or .txt fallback).
const GUTENBERG_CACHE_DIR = path.join(PROJECT_ROOT, 'cache', 'gutenberg-reads');

function ensureCacheDir() {
  try { fs.mkdirSync(GUTENBERG_CACHE_DIR, { recursive: true }); } catch (e) { /* already exists */ }
}
ensureCacheDir();

// Builds the branded, paginated reader shell that wraps a book's raw content
// (either Gutenberg's own HTML or plain text, already normalized to an inner
// HTML string by the caller). Pagination is done with plain CSS columns —
// the content is laid out as N screen-width columns and JS slides between
// them with a transform, no external reader library needed. Works with
// whatever markup Gutenberg's files happen to contain.
function buildReaderShell({ bookId, title, bodyInner, extraHeadHtml, baseTag }) {
  const safeTitle = (title || 'Reading').replace(/</g, '&lt;');
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${baseTag || ''}
<title>${safeTitle} — MindShift Books</title>
<link rel="icon" type="image/jpeg" href="https://mindshiftbooks.shop/MINDSHIFT.jpg">
<link rel="shortcut icon" type="image/jpeg" href="https://mindshiftbooks.shop/MINDSHIFT.jpg">
${extraHeadHtml || ''}
<style>
  html,body{margin:0;padding:0;}
  body{font-family:Georgia,'Times New Roman',serif;background:#faf9f5;color:#1c1c1c;-webkit-text-size-adjust:100%;}
  a{color:#4f46e5;}
  img{max-width:100%;height:auto;}
  .msb-reader-header{
    position:sticky;top:0;left:0;right:0;z-index:1000;height:52px;
    display:flex;align-items:center;gap:10px;padding:0 14px;
    background:linear-gradient(90deg,#4f46e5,#06b6d4);color:#fff;
    font-family:'Inter',system-ui,-apple-system,sans-serif;
    box-shadow:0 1px 6px rgba(0,0,0,.18);
  }
  .msb-reader-header .back{color:#fff;text-decoration:none;opacity:.95;display:flex;align-items:center;flex-shrink:0;}
  .msb-reader-header .back svg{width:19px;height:19px;}
  .msb-reader-header .logo{width:22px;height:22px;border-radius:5px;flex-shrink:0;background:#fff;}
  .msb-reader-header .title{font-weight:700;font-size:0.86rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;}
  .msb-reader-header .dl{color:#fff;text-decoration:none;display:flex;align-items:center;gap:6px;flex-shrink:0;background:rgba(255,255,255,.18);border-radius:999px;padding:7px 12px;font-weight:700;font-size:0.78rem;}
  .msb-reader-header .dl svg{width:16px;height:16px;}
  .msb-reader-header .dl.busy{opacity:.6;pointer-events:none;}
  .msb-reader-content{
    max-width:720px;margin:0 auto;box-sizing:border-box;
    padding:26px 22px 60px;font-size:17px;line-height:1.75;
  }
  .msb-reader-content h1,.msb-reader-content h2,.msb-reader-content h3{line-height:1.3;}
</style>
</head>
<body>
<div class="msb-reader-header">
  <a class="back" href="https://mindshiftbooks.shop/free-ebooks" aria-label="Back to Free eBooks">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
  </a>
  <img class="logo" src="https://mindshiftbooks.shop/MINDSHIFT.jpg" alt="">
  <div class="title">${safeTitle}</div>
  ${bookId ? `<a class="dl" id="msbDl" href="https://mindshiftbooks.shop/download/${bookId}" download aria-label="Download this eBook" title="Download eBook"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg><span id="msbDlLabel">Download</span></a>` : ''}
</div>
${bookId ? `<script>
(function(){
  var a=document.getElementById('msbDl'),l=document.getElementById('msbDlLabel');
  if(!a||!l)return;
  function set(t){l.textContent=t;}
  a.addEventListener('click',function(ev){
    ev.preventDefault();
    if(a.getAttribute('data-busy'))return;
    a.setAttribute('data-busy','1');a.style.opacity='.7';set('Preparing…');
    var url=window.location.origin+'/download/${bookId}';
    var ctrl=('AbortController' in window)?new AbortController():null;
    var t=setTimeout(function(){if(ctrl)ctrl.abort();},60000);
    fetch(url,ctrl?{signal:ctrl.signal}:{}).then(function(r){
      clearTimeout(t);
      if(!r.ok)throw new Error('HTTP '+r.status);
      var cd=r.headers.get('Content-Disposition')||'',m=cd.match(/filename="([^"]+)"/);
      return r.blob().then(function(b){return {b:b,n:m?m[1]:'MindShift_Books_eBook.epub'};});
    }).then(function(x){
      var d=document.createElement('a');d.href=URL.createObjectURL(x.b);d.download=x.n;
      document.body.appendChild(d);d.click();
      setTimeout(function(){URL.revokeObjectURL(d.href);d.remove();},15000);
      set('Downloaded ✓');setTimeout(function(){set('Download');},2500);
    }).catch(function(){
      set('Try again');setTimeout(function(){set('Download');},3500);
    }).then(function(){a.removeAttribute('data-busy');a.style.opacity='';});
  });
})();
</script>` : ''}
<div class="msb-reader-content">${bodyInner}</div>
</body>
</html>`;
}

// Wraps Gutenberg's own HTML file for the reader shell above. Extracts any
// <style> the file itself ships with (Gutenberg's converter often adds
// classes like i{font-style:italic} or .chapter{...}) and keeps it, since
// dropping it would break formatting the book actually relies on. A <base>
// tag points back at the file's original Gutenberg directory so relative
// images inside the file still load (the page URL itself stays on our
// domain — only background asset requests touch gutenberg.org, same as any
// site embedding external images).
function wrapGutenbergHtml(rawHtml, sourceUrl, title, bookId) {
  const baseDir = sourceUrl.slice(0, sourceUrl.lastIndexOf('/') + 1);
  const baseTag = `<base href="${baseDir}">`;

  const headMatch = rawHtml.match(/<head[^>]*>([\s\S]*?)<\/head>/i);
  const styleTags = headMatch ? (headMatch[1].match(/<style[\s\S]*?<\/style>/gi) || []) : [];

  const bodyMatch = rawHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const bodyInner = bodyMatch ? bodyMatch[1] : rawHtml;

  return buildReaderShell({
    bookId,
    title,
    bodyInner,
    extraHeadHtml: styleTags.join('\n'),
    baseTag
  });
}

function wrapPlainTextAsHtml(rawText, title, bookId) {
  const safeBody = rawText.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const bodyInner = `<pre style="white-space:pre-wrap;font-family:inherit;font-size:inherit;line-height:inherit;margin:0;">${safeBody}</pre>`;
  return buildReaderShell({ bookId, title, bodyInner });
}


// ---------------- FREE EBOOKS — download (/download/:id) ----------------
// Gives the reader the book as a file. Prefers EPUB (works in every e-reader
// app, Kindle via Send-to-Kindle, Apple Books...) and falls back to plain
// text. Like /read/:id, the file is fetched from gutenberg.org server-side
// once, cached on our disk, and every later download comes from us.
const GUTENBERG_DL_DIR = path.join(PROJECT_ROOT, 'cache', 'gutenberg-downloads');


// ---- Download branding ----------------------------------------------------
// Every downloaded file carries MindShift Books branding: a branded title page
// at the start and a "more from us" page at the end. Branding is applied once,
// before the file is cached, so later downloads cost nothing extra. If
// anything goes wrong the plain file is served instead — a download never
// fails because of branding.
const SITE_URL = 'https://mindshiftbooks.shop';
let brandLogoBuf = null; // small JPEG of the logo, built once and kept in memory
async function getBrandLogo() {
  if (brandLogoBuf !== null) return brandLogoBuf || null;
  try {
    const sharp = require('sharp');
    brandLogoBuf = await sharp(path.join(PROJECT_ROOT, 'public', 'MINDSHIFT.jpg'))
      .resize(260, 260, { fit: 'cover' }).jpeg({ quality: 82 }).toBuffer();
  } catch (e) {
    console.warn('[download] logo not available, branding without it:', e && e.message ? e.message : e);
    brandLogoBuf = false;
  }
  return brandLogoBuf || null;
}

function xmlEsc(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const BRAND_CSS = `body{font-family:Georgia,serif;margin:0;padding:0;text-align:center;color:#1c1c1c;}
.msb-wrap{padding:8% 7% 6%;}
.msb-logo{width:96px;height:96px;border-radius:20px;margin:0 auto 14px;display:block;}
.msb-brand{font-family:Helvetica,Arial,sans-serif;font-weight:800;font-size:1.05em;letter-spacing:.14em;color:#4f46e5;margin:0 0 6px;}
.msb-pill{display:inline-block;font-family:Helvetica,Arial,sans-serif;font-size:.7em;font-weight:700;letter-spacing:.08em;color:#fff;background:#4f46e5;padding:4px 14px;border-radius:999px;margin:0 0 30px;}
.msb-title{font-size:1.7em;line-height:1.25;margin:0 0 8px;color:#111;}
.msb-author{font-size:1.05em;color:#555;margin:0 0 34px;}
.msb-rule{border:0;border-top:2px solid #4f46e5;width:56px;margin:0 auto 26px;}
.msb-text{font-size:.95em;line-height:1.6;color:#444;margin:0 0 14px;}
.msb-link{font-family:Helvetica,Arial,sans-serif;font-weight:700;color:#4f46e5;text-decoration:none;}
.msb-small{font-size:.75em;color:#888;margin-top:30px;}`;

function brandFrontXhtml(title, author, hasLogo) {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en" xml:lang="en"><head><meta charset="utf-8"/><title>${xmlEsc(title)}</title><link rel="stylesheet" type="text/css" href="msb-brand.css"/></head>
<body><div class="msb-wrap">
${hasLogo ? '<img class="msb-logo" src="msb-logo.jpg" alt="MindShift Books"/>' : ''}
<p class="msb-brand">MINDSHIFT BOOKS</p>
<p class="msb-pill">FREE EBOOK</p>
<h1 class="msb-title">${xmlEsc(title)}</h1>
${author ? `<p class="msb-author">by ${xmlEsc(author)}</p>` : ''}
<hr class="msb-rule"/>
<p class="msb-text">A free read from MindShift Books &#8212; books on mindset, money, productivity &amp; purpose.</p>
<p class="msb-text"><a class="msb-link" href="${SITE_URL}">mindshiftbooks.shop</a></p>
<p class="msb-small">Public-domain title via Project Gutenberg.</p>
</div></body></html>`;
}

function brandEndXhtml(hasLogo) {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en" xml:lang="en"><head><meta charset="utf-8"/><title>More from MindShift Books</title><link rel="stylesheet" type="text/css" href="msb-brand.css"/></head>
<body><div class="msb-wrap">
${hasLogo ? '<img class="msb-logo" src="msb-logo.jpg" alt="MindShift Books"/>' : ''}
<p class="msb-brand">MINDSHIFT BOOKS</p>
<hr class="msb-rule"/>
<p class="msb-text">Enjoyed this read? There&#8217;s more waiting for you.</p>
<p class="msb-text"><a class="msb-link" href="${SITE_URL}/free-ebooks">More free eBooks</a></p>
<p class="msb-text"><a class="msb-link" href="${SITE_URL}/books">Explore our books</a></p>
<p class="msb-text"><a class="msb-link" href="${SITE_URL}">mindshiftbooks.shop</a></p>
</div></body></html>`;
}

// Adds the branded pages to an EPUB (a zip). Returns the new Buffer, or the
// original Buffer untouched if the file can't be branded for any reason.
async function brandEpub(buf, meta) {
  try {
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(buf);
    const container = zip.file('META-INF/container.xml');
    if (!container) return buf;
    const cx = await container.async('string');
    const m = cx.match(/full-path\s*=\s*"([^"]+)"/);
    if (!m) return buf;
    const opfPath = m[1];
    const opfFile = zip.file(opfPath);
    if (!opfFile) return buf;
    let opf = await opfFile.async('string');
    if (!/<\/manifest>/.test(opf) || !/<spine[^>]*>/.test(opf) || !/<\/spine>/.test(opf)) return buf;
    if (opf.indexOf('msb-front') !== -1) return buf; // already branded

    const dir = opfPath.indexOf('/') === -1 ? '' : opfPath.slice(0, opfPath.lastIndexOf('/') + 1);
    const logo = await getBrandLogo();

    zip.file(dir + 'msb-brand.css', BRAND_CSS);
    zip.file(dir + 'msb-front.xhtml', brandFrontXhtml(meta.title, meta.author, !!logo));
    zip.file(dir + 'msb-end.xhtml', brandEndXhtml(!!logo));
    if (logo) zip.file(dir + 'msb-logo.jpg', logo);

    const items = [
      '<item id="msb-css" href="msb-brand.css" media-type="text/css"/>',
      '<item id="msb-front" href="msb-front.xhtml" media-type="application/xhtml+xml"/>',
      '<item id="msb-end" href="msb-end.xhtml" media-type="application/xhtml+xml"/>'
    ];
    if (logo) items.push('<item id="msb-logo" href="msb-logo.jpg" media-type="image/jpeg"/>');
    opf = opf.replace('</manifest>', items.join('\n') + '\n</manifest>');

    // Title page goes first — unless the book's first page is its cover, in
    // which case it goes right after the cover so the cover still opens first.
    const firstRef = opf.match(/<spine[^>]*>\s*(<itemref[^>]*>)/);
    const afterCover = firstRef && /cover/i.test(firstRef[1]);
    if (afterCover) {
      opf = opf.replace(firstRef[1], firstRef[1] + '\n<itemref idref="msb-front"/>');
    } else {
      opf = opf.replace(/(<spine[^>]*>)/, '$1\n<itemref idref="msb-front"/>');
    }
    opf = opf.replace('</spine>', '<itemref idref="msb-end"/>\n</spine>');
    zip.file(opfPath, opf);

    // EPUB rule: "mimetype" must stay the first entry and stay uncompressed.
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    return await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' });
  } catch (e) {
    console.warn('[download] could not brand epub, serving it plain:', e && e.message ? e.message : e);
    return buf;
  }
}

function brandText(buf, meta) {
  const line = '='.repeat(56);
  const head = `${line}\n  MINDSHIFT BOOKS  -  FREE EBOOK\n\n  ${meta.title}${meta.author ? `\n  by ${meta.author}` : ''}\n\n  More free reads: ${SITE_URL}/free-ebooks\n${line}\n\n\n`;
  const foot = `\n\n\n${line}\n  Enjoyed this read? There's more at ${SITE_URL}\n  MindShift Books - mindset, money, productivity & purpose\n${line}\n`;
  return Buffer.concat([Buffer.from(head, 'utf8'), buf, Buffer.from(foot, 'utf8')]);
}

function downloadFileName(title, id, ext) {
  const base = String(title || `book-${id}`)
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || `book_${id}`;
  return `${base}_MindShift_Books.${ext}`;
}

function sendDownload(res, filePathOrBuf, name, type) {
  res.set({
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    'Cache-Control': 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff'
  });
  if (Buffer.isBuffer(filePathOrBuf)) return res.send(filePathOrBuf);
  return fs.createReadStream(filePathOrBuf).pipe(res);
}

// Resolves with the first response that passes isValid; null if none do.
// Every URL is tried AT THE SAME TIME — a dead or slow source no longer holds
// up the working one (before, they were tried one after another).
function firstValid(urls, timeoutMs, isValid) {
  return new Promise((resolve) => {
    let pending = urls.length, done = false;
    urls.forEach((url) => {
      fetchWithTimeout(url, timeoutMs, true).then((buf) => {
        if (!done && buf && isValid(buf)) { done = true; resolve(buf); }
      }).catch(() => {}).then(() => { if (--pending === 0 && !done) resolve(null); });
    });
  });
}
const isEpubBuf = (b) => b.length > 1000 && b[0] === 0x50 && b[1] === 0x4b; // zip header "PK"

// Gets one book's branded download ready — from disk if it's already there,
// otherwise fetched, branded and saved. Concurrent requests for the same book
// (a visitor tapping twice, or the background warm-up) share one job.
const dlInflight = new Map();
async function getBookFile(id) {
  const known = freeCatalog.find(b => b.id === Number(id));
  const meta = { title: (known && known.title) || `Book #${id}`, author: known && known.author };
  const epubPath = path.join(GUTENBERG_DL_DIR, `${id}.msb.epub`); // .msb = branded copy
  const txtPath = path.join(GUTENBERG_DL_DIR, `${id}.msb.txt`);
  const epubName = downloadFileName(known && known.title, id, 'epub');
  const txtName = downloadFileName(known && known.title, id, 'txt');

  if (fs.existsSync(epubPath)) return { cached: true, data: epubPath, name: epubName, type: 'application/epub+zip' };
  if (fs.existsSync(txtPath)) return { cached: true, data: txtPath, name: txtName, type: 'text/plain; charset=utf-8' };
  if (dlInflight.has(id)) return dlInflight.get(id);

  const job = (async () => {
    try { fs.mkdirSync(GUTENBERG_DL_DIR, { recursive: true }); } catch (e) { /* already exists */ }
    const mirror = `https://gutenberg.pglaf.org/cache/epub/${id}/pg${id}`;
    const main = `https://www.gutenberg.org/cache/epub/${id}/pg${id}`;

    // 1) Full EPUB (with cover/images) — every source raced together.
    let buf = await firstValid([
      `${mirror}-images-3.epub`, `${mirror}-images.epub`,
      `${main}-images-3.epub`, `https://www.gutenberg.org/ebooks/${id}.epub3.images`
    ], 20000, isEpubBuf);
    // 2) Lighter EPUB without images.
    if (!buf) buf = await firstValid([`${mirror}.epub`, `${main}.epub`, `https://www.gutenberg.org/ebooks/${id}.epub.noimages`], 15000, isEpubBuf);
    if (buf) {
      const branded = await brandEpub(buf, meta);
      await fs.promises.writeFile(epubPath, branded).catch((err) => console.error('[download] cache write failed:', err.message));
      return { cached: false, data: branded, name: epubName, type: 'application/epub+zip' };
    }

    // 3) No EPUB anywhere — plain-text edition.
    const txt = await firstValid([`${mirror}.txt`, `${main}.txt`, `https://www.gutenberg.org/ebooks/${id}.txt.utf-8`], 15000, (b) => b.length > 500);
    if (txt) {
      const branded = brandText(txt, meta);
      await fs.promises.writeFile(txtPath, branded).catch((err) => console.error('[download] cache write failed:', err.message));
      return { cached: false, data: branded, name: txtName, type: 'text/plain; charset=utf-8' };
    }
    return null;
  })().finally(() => dlInflight.delete(id));
  dlInflight.set(id, job);
  return job;
}

// HEAD (sent quietly when a book's drawer opens) prepares the file on the
// server without sending any of it — Express runs this same handler for HEAD
// and drops the body — so by the time the visitor taps Download it's ready.
router.get('/download/:id', async (req, res) => {
  const id = req.params.id.replace(/[^0-9]/g, '');
  if (!id) return res.status(400).send('Invalid book id.');
  const fail = () => res.status(502).send(`<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;padding:32px;text-align:center"><h3>Couldn\u2019t download this book right now</h3><p>Please try again in a moment.</p><p><a href="/free-ebooks">\u2190 Back to Free eBooks</a></p></body>`);
  try {
    const r = await getBookFile(id);
    if (!r) { console.error(`[download] could not fetch book ${id} from Gutenberg`); return fail(); }
    return sendDownload(res, r.data, r.name, r.type);
  } catch (e) {
    console.error('[download] failed for book', id, e && e.message ? e.message : e);
    return fail();
  }
});

// Background warm-up: a minute after boot, quietly prepare every catalog book
// (most popular first, one every couple of seconds) so downloads are instant
// from the first tap. Render's disk can reset on redeploy, so this re-runs on
// each boot; books already on disk are skipped immediately.
async function warmupDownloads() {
  await new Promise(r => setTimeout(r, 60 * 1000));
  const ids = freeCatalog.slice().sort((a, b) => (b.downloads || 0) - (a.downloads || 0)).map(b => b.id);
  let prepared = 0;
  for (const id of ids) {
    try {
      const r = await getBookFile(String(id));
      if (r && !r.cached) { prepared++; await new Promise(res => setTimeout(res, 2000)); }
    } catch (e) { /* keep going */ }
  }
  console.log(`[download] warm-up done: ${prepared} new book(s) prepared, ${ids.length} in catalog`);
}


router.get('/read/:id', async (req, res) => {
  const id = req.params.id.replace(/[^0-9]/g, '');
  if (!id) return res.status(400).send('Invalid book id.');
  // v9 = Download button shows progress/errors via fetch. v8 = Download link made absolute (the page's <base> tag broke the relative one). v7 = adds the Download button to the reader header (v6 = adds a favicon link — the reader shell had no <link rel="icon">
  // at all, so browser tabs fell back to the default globe icon instead of
  // our logo). Bumping this suffix is how old cached pages get replaced —
  // no purge job needed, they just become orphaned and the next request
  // writes a fresh v7 file instead.
  const cachePath = path.join(GUTENBERG_CACHE_DIR, `${id}.v9.html`);

  try {
    if (fs.existsSync(cachePath)) {
      res.set('Content-Type', 'text/html; charset=utf-8');
      return fs.createReadStream(cachePath).pipe(res);
    }

    // No Gutendex here (Render is Cloudflare-blocked from it) — go straight
    // to gutenberg.org's own file URLs.
    const direct = await fetchGutenbergTextDirect(id);
    if (!direct) {
      console.error(`[read] could not fetch book ${id} from Gutenberg (see [free-ebooks] lines above for status codes)`);
      return res.status(502).send(`<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;padding:32px;text-align:center"><h3>Couldn\u2019t load this book right now</h3><p>Please try again in a moment.</p><p><a href="/free-ebooks">\u2190 Back to Free eBooks</a></p></body>`);
    }
    const known = freeCatalog.find(b => b.id === Number(id));
    let title = known ? known.title : null;
    if (known) {
      // Sanity check for hand-entered catalog ids: warn (in Render logs) if the
      // Gutenberg file's own title shares no word with the catalog title.
      const gm = direct.text.match(/<title>([\s\S]*?)<\/title>/i) || direct.text.match(/^Title:\s*(.+)$/im);
      if (gm) {
        const words = known.title.toLowerCase().split(/\W+/).filter(w => w.length > 3);
        const gt = gm[1].toLowerCase();
        if (words.length && !words.some(w => gt.includes(w))) {
          console.warn(`[free-ebooks] CATALOG MISMATCH: id ${id} is "${known.title}" in the catalog but Gutenberg says "${gm[1].replace(/\s+/g, ' ').trim()}" — fix or remove this entry.`);
        }
      }
    }
    if (!title) {
      // Book came from the live Gutendex list, so it isn't in our saved catalog —
      // read the title out of the Gutenberg file itself.
      const tm = direct.text.match(/<title>([\s\S]*?)<\/title>/i) || direct.text.match(/^Title:\s*(.+)$/im);
      title = tm ? tm[1].replace(/^The Project Gutenberg eBook of\s*/i, '').replace(/\s+/g, ' ').trim() : `Book #${id}`;
    }
    const html = direct.isHtml
      ? wrapGutenbergHtml(direct.text, direct.url, title, id)
      : wrapPlainTextAsHtml(direct.text, title, id);

    ensureCacheDir();
    fs.writeFile(cachePath, html, 'utf8', (err) => {
      if (err) console.error('[read] cache write failed:', err.message);
    });

    res.set('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch (e) {
    console.error('[read] failed to serve book', id, e && e.message ? e.message : e);
    res.status(500).send('Could not load this book right now. Please try again.');
  }
});

// /config endpoint for client (Paystack public key + optional publicPdf fallback)
router.get('/config', (req, res) => {
  return res.json({ paystackPublicKey: PAYSTACK_PUBLIC_KEY || null, publicPdfUrl: PUBLIC_PDF_URL || null });
});

// ---------------- BOOK PREVIEW PAGE ----------------
// /preview?id=<productId> — and the old pretty URLs (/gcwa-preview, /tda-preview,
// …) still work, because a product's preview.slug maps them to the same page.
// The server drops the book's title/OG tags + data into the template so link
// previews (WhatsApp, X, Google) stay per-book even though it's one HTML file.
// ── Short share links ─────────────────────────────────────────────────────────────────────────────
// Every book has a short, random-looking code, so its share link is  https://mindshiftbooks.shop/<code>
// (like selar.com/6w6y57y1ne). It opens the same book page as /review?id=<full-id>, with the same
// WhatsApp / Facebook preview. The old forms /review?id=<full-id> and /b/<code-or-full-id> keep working.
// To give a NEW book a short link: add one line below ('full-id': 'code'). Codes are permanent once shared —
// don't change a code that's already out there. Rules: 7+ lowercase letters/digits, unique, and not the name
// of an existing page (so it can never shadow /books, /login, ...).
const BOOK_SHORT_CODES = {
  'the-discipline-advantage': 'vkwzyf3',
  'getting-clients-without-ads': 'nrhjfbr',
  'escape-your-environment-or-become-it': 'fzcgwrh',
  'the-money-mindset-gap': 'scjhb5x',
  'broke-confused-and-trying': 'j3atsqs',
  'when-god-feels-silent': 'a3nmamb',
  'becoming-a-social-media-manager': 'q5wjsav',
  'mindshift-101': 'khvzjv2',
  'mindshift-advanced': 'bd73cd9'
};
const _bookCodeToId = {};
Object.keys(BOOK_SHORT_CODES).forEach(id => { if (PRODUCTS[id]) _bookCodeToId[BOOK_SHORT_CODES[id]] = id; });
function shortCodeFor(id) { return BOOK_SHORT_CODES[id] || (PRODUCTS[id] && PRODUCTS[id].shortCode) || null; }
// Books published through MindShift Publishing get their short code at runtime (see server/author-catalog.js).
function registerShortCode(code, id) { if (code && id) _bookCodeToId[String(code).toLowerCase()] = id; }
function unregisterShortCode(code) { if (code) delete _bookCodeToId[String(code).toLowerCase()]; }
// short code only -> full product id (or null). Used for the root link  /<code>
function bookIdForShortCode(code) { return _bookCodeToId[String(code || '').toLowerCase()] || null; }
// short code OR full product id -> full product id (or null). Used by /b/<x> and the product API.
function resolveBookCode(code) {
  const raw = String(code || '');
  if (PRODUCTS[raw]) return raw;
  const low = raw.toLowerCase();
  if (PRODUCTS[low]) return low;
  return _bookCodeToId[low] || null;
}

const PREVIEW_SLUGS = {};
Object.values(PRODUCTS).forEach(p => {
  if (p.preview && p.preview.slug) PREVIEW_SLUGS[p.preview.slug] = p.id;
});

function escAttr(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function servePreviewPage(req, res, id) {
  const p = PRODUCTS[id];
  const pub = publicPreview(p);
  if (!pub) {
    return res.status(404).sendFile(path.join(PROJECT_ROOT, 'public', '404.html'));
  }
  fs.readFile(path.join(PROJECT_ROOT, 'server', 'preview-template.html'), 'utf8', (err, tpl) => {
    if (err) {
      console.error('[preview] template read failed:', err.message);
      return res.status(500).type('text/plain').send('Could not load this preview right now.');
    }
    const base = (process.env.PUBLIC_URL || 'https://mindshiftbooks.shop').replace(/\/$/, '');
    const title = `Preview — ${p.title} | MindShift Books`;
    const ogTitle = `Free Preview — ${p.title} | MindShift Books`;
    const desc = pub.intro || `Read a free preview of ${p.title} before you buy.`;
    const image = p.preview.ogImage || p.coverPath;
    const imageUrl = image ? `${base}/${encodeURI(image)}` : `${base}/og-image.jpg`;
    const canonical = p.preview.slug ? `${base}/${p.preview.slug}-preview` : `${base}/preview?id=${encodeURIComponent(p.id)}`;
    const boot = {
      id: p.id, title: p.title,
      priceNGN: p.priceNGN || null, isFree: !!p.isFree, originalPriceNGN: p.originalPriceNGN || null,
      preview: pub
    };
    const head = [
      `<title>${escAttr(title)}</title>`,
      `<meta name="description" content="${escAttr(desc)}"/>`,
      `<meta property="og:type" content="website" />`,
      `<meta property="og:site_name" content="MindShift Books" />`,
      `<meta property="og:title" content="${escAttr(ogTitle)}" />`,
      `<meta property="og:description" content="${escAttr(desc)}" />`,
      `<meta property="og:url" content="${escAttr(canonical)}" />`,
      `<meta property="og:image" content="${escAttr(imageUrl)}" />`,
      p.preview.ogImage ? `<meta property="og:image:width" content="1200" />\n  <meta property="og:image:height" content="630" />` : '',
      `<meta name="twitter:card" content="summary_large_image" />`,
      `<meta name="twitter:title" content="${escAttr(ogTitle)}" />`,
      `<meta name="twitter:description" content="${escAttr(desc)}" />`,
      `<meta name="twitter:image" content="${escAttr(imageUrl)}" />`,
      `<link rel="canonical" href="${escAttr(canonical)}" />`,
      `<script>window.__PREVIEW__ = ${JSON.stringify(boot).replace(/</g, '\\u003c')};</script>`
    ].filter(Boolean).join('\n  ');
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.send(tpl.replace('<!--PREVIEW_HEAD-->', head));
  });
}

router.get('/preview', (req, res) => servePreviewPage(req, res, String(req.query.id || '')));

// Legacy pretty URLs — /gcwa-preview, /escape-preview, /mmg-preview, /tda-preview,
// /wgfs-preview, /bct-preview. Unknown slugs fall through to the rest of the app.
router.get('/:slug-preview', (req, res, next) => {
  const id = PREVIEW_SLUGS[req.params.slug];
  if (!id) return next();
  servePreviewPage(req, res, id);
});

// Structured data endpoint — Google uses this for rich results / image search
router.get('/schema/:productId', (req, res) => {
  const product = PRODUCTS[req.params.productId];
  if (!product) return res.status(404).json({ error: 'Not found' });
  const publicBase = process.env.PUBLIC_URL || 'https://mindshiftbooks.shop';
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'Book',
    name: product.title,
    author: { '@type': 'Person', name: product.author || 'MindShift Books' },
    publisher: { '@type': 'Organization', name: 'MindShift Books', url: publicBase },
    image: product.coverPath ? `${publicBase}/${product.coverPath}` : undefined,
    description: product.description || undefined,
    inLanguage: product.language || 'en',
    numberOfPages: product.pages || undefined,
    genre: product.genre || undefined,
    offers: {
      '@type': 'Offer',
      priceCurrency: 'NGN',
      price: product.priceNGN || 0,
      availability: 'https://schema.org/InStock',
      url: `${publicBase}/review?id=${product.id}`
    }
  };
  res.setHeader('Content-Type', 'application/ld+json');
  res.json(schema);
});

module.exports = router;
module.exports.PRODUCTS = PRODUCTS;
module.exports.resolveBookCode = resolveBookCode;
module.exports.bookIdForShortCode = bookIdForShortCode;
module.exports.registerShortCode = registerShortCode;
module.exports.unregisterShortCode = unregisterShortCode;
module.exports.mintDownloadToken = mintDownloadToken;
module.exports.validateDownloadToken = validateDownloadToken;
module.exports.warmupDownloads = warmupDownloads;

// Kept so server.js's existing call still works. Nothing to warm any more —
// the catalog is loaded from disk at boot and served from memory.
module.exports.warmupFreeEbooksCache = async function warmupFreeEbooksCache() {
  console.log(`[free-ebooks] ready: ${freeCatalog.length} books in memory`);
};
