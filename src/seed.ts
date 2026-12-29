import type { Lead } from "./inbox.ts";

// Fictional examples, oldest first. Prior conversations are imported without simulating a send.
export const examples: Pick<Lead, "name" | "email" | "message" | "status" | "stage">[] = [
  {
    name: "Theo Moss", email: "theo.moss@example.com", status: "sent", stage: "closed",
    message: "We’d like a new logo for Pebble & Pip, our independent stationery brand.",
  },
  {
    name: "Ana Ruiz", email: "ana.ruiz@example.com", status: "sent", stage: "qualified",
    message: "Our ceramics studio needs an online store for 40 pieces. We have €6,000 for the build.",
  },
  {
    name: "Sam Ellis", email: "sam.ellis@example.com", status: "sent", stage: "contacted",
    message: "Could we book a call about a landing page for our summer workshops?",
  },
  {
    name: "Ava Bell", email: "ava.bell@example.com", status: "sent", stage: "contacted",
    message: "We’re opening a bakery next month and need a small site with our menu and hours.",
  },
  {
    name: "Owen Park", email: "owen.park@example.com", status: "pending", stage: "new",
    message: "I’m exploring a new project for my print studio. Could you tell me how you work?",
  },
  {
    name: "Leila Reed", email: "leila.reed@example.com", status: "pending", stage: "new",
    message: "We need a portfolio for our architecture practice. Can you work within a £4,500 budget?",
  },
  {
    name: "Maya Chen", email: "maya.chen@example.com", status: "pending", stage: "new",
    message: "We’re launching Fern & Fold, a small design studio, in 6 weeks. We have $8,000 for a website to showcase our work and attract new clients. Could we set up a call this week?",
  },
];
