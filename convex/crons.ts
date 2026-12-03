import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval("day-2 pushes", { minutes: 15 }, internal.day2Delivery.dispatch, {});

export default crons;
