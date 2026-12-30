import type { ExamEvent, IsoDate, SemesterView, Task } from "@hayzen/contracts";
import { createDemoSemester, parseDueAt } from "@hayzen/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import TodayPage, { partitionTasks } from "./today";

const view = vi.hoisted(() => ({}) as { now: Date; semester: SemesterView });
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
}));
vi.mock("~/state/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/store")>()),
  useSemester: () => view.semester,
  useNow: () => view.now,
  useHayzen: () => ({
    settings: { timezone: "America/Toronto" },
    mode: "live",
    semester: view.semester,
  }),
  useUi: () => ({}),
}));

function makeTask(partial: Omit<Partial<Task>, "id"> & { id: string; title: string }): Task {
  return {
    done: false,
    createdAt: "2026-12-10T12:00:00.000Z",
    ...partial,
    id: partial.id as Task["id"],
  };
}

describe("partitionTasks", () => {
  it("separates open and completed tasks with due-soonest open order and most-recently-completed done order", () => {
    const tasks: Task[] = [
      makeTask({
        id: "t_done_old",
        title: "Old done",
        done: true,
        completedAt: "2026-12-15T10:00:00.000Z",
      }),
      makeTask({
        id: "t_open_nodue",
        title: "No due date",
        createdAt: "2026-12-12T10:00:00.000Z",
      }),
      makeTask({
        id: "t_open_soon",
        title: "Due soon",
        due: {
          instant: "2026-12-19T22:00:00.000Z",
          date: "2026-12-19" as IsoDate,
          tz: "America/Toronto",
          dateOnly: false,
        },
      }),
      makeTask({
        id: "t_done_new",
        title: "Just completed",
        done: true,
        completedAt: "2026-12-18T18:00:00.000Z",
      }),
    ];

    const { open, done } = partitionTasks(tasks);
    expect(open.map((t) => t.id)).toEqual(["t_open_soon", "t_open_nodue"]);
    expect(done.map((t) => t.id)).toEqual(["t_done_new", "t_done_old"]);
  });
});

describe("deadlines on Today", () => {
  const la = "America/Los_Angeles";
  function render(deadlines: [title: string, instant: string, tz: string][]) {
    view.now = new Date("2026-11-18T14:40:00Z");
    const demo = createDemoSemester(view.now);
    view.semester = {
      ...demo,
      meetings: [],
      exams: [],
      tasks: [],
      changes: [],
      assessments: deadlines.map(([title, instant, tz], i) => ({
        ...demo.assessments[i]!,
        title,
        due: parseDueAt(instant, tz),
        state: "upcoming",
        score: null,
        submittable: true,
        submissionTracked: true,
      })),
    };
    const html = renderToStaticMarkup(<TodayPage />);
    return Array.from(html.matchAll(/<section\b.*?<\/section>/gs), ([section]) =>
      section.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
    );
  }

  it("keeps actionable deadlines on exactly one side of local midnight", () => {
    const [today, , overdue] = render([
      ["Field notes", "2026-11-18T04:15:00Z", "UTC"],
      ["Draft review", "2026-11-18T07:30:00Z", la],
    ]);
    expect(today).toMatch(/2:30 AM.*Draft review.*Overdue/);
    expect(today).not.toContain("Field notes");
    expect(overdue).toMatch(/Field notes.*Yesterday · 11:15 PM/);
    expect(overdue).not.toContain("Draft review");
  });

  it("lists later deadlines by local date and time without repeating tomorrow", () => {
    const [, tomorrow, later] = render([
      ["Studio journal", "2026-11-20T03:10:00Z", "UTC"],
      ["Lab notebook", "2026-11-20T07:30:00Z", la],
      ["Project brief", "2026-11-22T00:15:00Z", "UTC"],
      ["Peer feedback", "2026-11-22T02:00:00Z", "America/Toronto"],
    ]);
    expect(tomorrow).toMatch(/10:10 PM.*Studio journal/);
    expect(tomorrow).not.toContain("Lab notebook");
    expect(later).not.toContain("Studio journal");
    expect(later).toMatch(/Nov 20 Lab notebook.*2:30 AM.*Nov 21 Project brief.*7:15 PM/);
    expect(later).toMatch(/Project brief.*Peer feedback.*9:00 PM/);
  });
});

describe("exams on Today", () => {
  const now = new Date("2026-12-15T15:00:00.000Z");
  const exam = (location: string, date: string, startTime: string, endTime: string): ExamEvent => ({
    id: `exam_${location}` as ExamEvent["id"],
    courseCode: "TEST 1000",
    title: "Exam",
    examType: "Final",
    date,
    startTime,
    endTime,
    location,
    delivery: "in_person",
    alternate: false,
    sourceIds: [],
  });
  const render = (exams: ExamEvent[]) => {
    view.now = now;
    view.semester = { ...createDemoSemester(now), assessments: [], changes: [], tasks: [], exams };
    const [timeline = "", margin = ""] = renderToStaticMarkup(<TodayPage />).split("<aside");
    return { timeline, margin };
  };

  it("shows today's and tomorrow's exams on the day, and later ones under Coming up", () => {
    const { timeline, margin } = render([
      exam("Gym B", "2026-12-15", "14:00", "16:00"),
      exam("Gym A", "2026-12-16", "09:00", "11:00"),
      exam("Gym C", "2026-12-17", "09:00", "11:00"),
    ]);
    expect(timeline).toContain("Gym A");
    expect(timeline).toContain("Gym B");
    expect(timeline).not.toContain("Gym C");
    expect(margin).toContain("Gym C");
    expect(margin).not.toMatch(/Gym [AB]/);
  });

  it("warns about conflicting exams tomorrow when nothing is coming up after", () => {
    const { margin } = render([
      exam("Gym A", "2026-12-16", "09:00", "11:00"),
      exam("Gym B", "2026-12-16", "10:00", "12:00"),
    ]);
    expect(margin).toContain("Exam conflict to check");
    expect(margin).not.toContain("Coming up");
  });
});

describe("a school whose class times or exams Hayzen cannot read", () => {
  it("says nothing is due on an empty day, not that there are no classes", () => {
    const now = new Date("2026-12-05T14:00:00-05:00");
    view.now = now;
    const empty = { ...createDemoSemester(now), assessments: [], exams: [] };
    view.semester = { ...empty, meetings: [] };
    const html = renderToStaticMarkup(<TodayPage />);
    expect(html).toContain("Nothing due.");
    expect(html).not.toContain("No classes");

    const meetings = empty.meetings.filter((m) => m.day !== "Sat" && m.day !== "Sun");
    view.semester = { ...empty, meetings };
    expect(renderToStaticMarkup(<TodayPage />)).toContain("No classes, exams or deadlines.");

    // Waterloo's timetable syncs, but its exams do not. Sample Data has both.
    view.semester = { ...empty, meetings, universityId: "waterloo" };
    expect(renderToStaticMarkup(<TodayPage />)).toContain("Nothing due.");
    view.semester = { ...view.semester, exams: createDemoSemester(now).exams };
    expect(renderToStaticMarkup(<TodayPage />)).toContain("No classes, exams or deadlines.");
  });
});

describe("between semesters", () => {
  it("lists the coming semester's classes", () => {
    view.now = new Date("2026-12-24T19:00:00.000Z");
    const demo = createDemoSemester(view.now);
    view.semester = {
      ...demo,
      nextTerm: {
        label: "Winter 2027",
        firstClassDate: "2027-01-11",
        meetings: [{ ...demo.meetings[0]!, courseCode: "SYNTH 2002", startDate: "2027-01-11" }],
      },
    };
    const html = renderToStaticMarkup(<TodayPage />);
    expect(html).toContain("SYNTH 2002");
    expect(html).toContain("Monday, January 11");
  });

  it("wishes the student a good break until the day the next semester's classes start", () => {
    const at = (iso: string) => {
      view.now = new Date(iso);
      return renderToStaticMarkup(<TodayPage />).match(
        /<h1[^>]*>(.*?)<\/h1>.*?<p[^>]*>(.*?)<\/p>/s,
      )!;
    };
    const demo = createDemoSemester(new Date("2026-12-23T15:00:00.000Z"));
    view.semester = {
      ...demo,
      assessments: [],
      changes: [],
      tasks: [],
      meetings: demo.meetings.map((m) => ({
        ...m,
        startDate: "2026-09-09",
        endDate: "2026-12-08",
      })),
      exams: [{ ...demo.exams[0]!, date: "2026-12-15" }],
      nextTerm: { label: "Winter 2027", firstClassDate: "2027-01-11" },
    };
    const onBreak = at("2026-12-23T15:00:00.000Z");
    expect(onBreak[1]).toBe("Enjoy your break.");
    expect(onBreak[2]).toBe("Winter 2027 classes start Monday, January 11.");
    // 11:30 pm on January 10 in Toronto, then midnight.
    expect(at("2027-01-11T04:30:00.000Z")[1]).toBe("Classes start tomorrow.");
    expect(at("2027-01-11T05:00:00.000Z")[1]).not.toMatch(/break|tomorrow/);
  });
});
