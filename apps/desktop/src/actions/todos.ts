import { getSessionTodoApi } from "@/api/chat";
import { SESSION_TODO, TODO_EXPLANATION } from "@arden-hq/protocol/sessions/todos";
import { getState } from "@/stores";

export async function fetchSessionTodo(sessionId: string): Promise<void> {
  try {
    const todo = await getSessionTodoApi(sessionId);
    getState().setSessionTodo(
      sessionId,
      todo.kind === SESSION_TODO.list
        ? {
            items: todo.items.map((item) => ({ content: item.content, status: item.status })),
            explanation:
              todo.explanation.kind === TODO_EXPLANATION.given ? todo.explanation.text : null,
            edited: todo.edited
          }
        : null
    );
  } catch {}
}
