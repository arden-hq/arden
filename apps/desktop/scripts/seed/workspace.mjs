const TASKS = [
  {
    text: "Write the release notes",
    body: "Cover the new Automations home and the Memory graph.\n\n### Steps\n- [x] Draft the Automations section\n- [ ] Draft the Memory section\n\nSend it to legal when both are done.",
    owner: "user"
  },
  {
    text: "Update the pricing page",
    body: "Swap the screenshots for the 2.0 ones.",
    owner: "user",
    done: "Published on Monday."
  },
  {
    text: "Get legal sign-off on the press kit",
    body: "Waiting on the review that lands Thursday.",
    owner: "user",
    block: "Waiting on legal review"
  },
  {
    text: "Record the launch walkthrough",
    body: "Five minutes, no cuts.",
    owner: "user",
    due: "2026-12-02T09:00:00.000Z"
  },
  {
    text: "Archive the beta feedback form",
    body: "Replaced by the in-app form.",
    owner: "user",
    cancel: true
  }
];

const HOME_TASKS = [
  { text: "Renew the passport", body: "Appointment booked for the 14th.", owner: "user" },
  {
    text: "Order a replacement filter",
    body: "Model number is on the old one.",
    owner: "user",
    done: "Ordered; arrives Friday."
  }
];

const READING_TASKS = [
  { text: "Finish the systems design book", body: "Chapters 7 to 9 left.", owner: "user" }
];

async function fileTasks(api, spaceId, tasks) {
  const filed = [];
  for (const spec of tasks) {
    let task = await api("POST", `/spaces/${spaceId}/work`, {
      text: spec.text,
      body: spec.body,
      owner: spec.owner
    });
    if (spec.block !== undefined) {
      task = await api("PATCH", `/spaces/work/${task.item_id}`, {
        expected_updated_at: task.updated_at,
        blocked: true,
        waiting_on: "external",
        block_reason: spec.block
      });
      await api("POST", `/spaces/work/${task.item_id}/comments`, {
        body: "Legal said the review lands Thursday."
      });
    }
    if (spec.due !== undefined) {
      task = await api("PATCH", `/spaces/work/${task.item_id}`, {
        expected_updated_at: task.updated_at,
        due_at: spec.due
      });
      await api("POST", `/spaces/work/${task.item_id}/comments`, {
        body: "Booked the studio for the morning."
      });
    }
    if (spec.done !== undefined) {
      task = await api("PATCH", `/spaces/work/${task.item_id}`, {
        expected_updated_at: task.updated_at,
        status: "done",
        completion_result: spec.done
      });
    }
    if (spec.cancel === true) {
      task = await api("PATCH", `/spaces/work/${task.item_id}`, {
        expected_updated_at: task.updated_at,
        status: "cancelled"
      });
    }
    filed.push(task);
  }
  return filed;
}

const pageContent = (page, body) => {
  const head = page.content.startsWith("---")
    ? page.content.slice(0, page.content.indexOf("---", 3) + 3)
    : "";
  return `${head}\n\n${body}\n`;
};

export async function seedWorkspace(engine) {
  const { api } = engine;
  const launch = await api("POST", "/spaces", {
    name: "Launch 2.0",
    instructions: "Ship the 2.0 launch: notes, pricing, press kit, walkthrough."
  });
  const home = await api("POST", "/spaces", {
    name: "Home and family",
    instructions: "Errands, paperwork and the house."
  });
  const reading = await api("POST", "/spaces", {
    name: "Reading list",
    instructions: "Books and long reads worth finishing."
  });
  for (const name of ["Garden", "Taxes", "Fitness", "Travel", "Pets", "Car"])
    await api("POST", "/spaces", {
      name,
      instructions: `Notes and errands for ${name.toLowerCase()}.`
    });
  const launchTasks = await fileTasks(api, launch.space_id, TASKS);
  await fileTasks(api, home.space_id, HOME_TASKS);
  await fileTasks(api, reading.space_id, READING_TASKS);
  const links = {
    [launch.page_path]:
      "# Launch 2.0\n\nShip date depends on legal. See [[areas/home-and-family]] for the week off and [[areas/reading-list]] for the talk references.\n\n- Release notes are drafted\n- Press kit waits on review",
    [home.page_path]:
      "# Home and family\n\nThe launch week overlaps with the passport appointment, see [[areas/launch-2-0]].\n\n- Passport appointment on the 14th\n- Filter ordered",
    [reading.page_path]:
      "# Reading list\n\nNotes for the launch talk live in [[areas/launch-2-0]].\n\n- Systems design book: chapters 7 to 9 left"
  };
  await new Promise((resolve) => setTimeout(resolve, 3000));
  for (const [path, body] of Object.entries(links)) {
    const listing = await api("GET", "/admin/wiki/pages");
    const entry = listing.pages.find((page) => page.path === path);
    if (entry === undefined) throw new Error(`Space page ${path} was not made`);
    const page = await api("GET", `/admin/wiki/pages/${entry.page_id}`);
    await api("PUT", `/admin/wiki/pages/${entry.page_id}`, {
      content: pageContent(page, body),
      expected_version: page.version,
      expected_head: listing.repository_head
    });
  }
  return {
    launch: launch.space_id,
    home: home.space_id,
    reading: reading.space_id,
    launchTasks
  };
}
