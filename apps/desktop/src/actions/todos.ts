import { getSessionTodoApi } from "@/api/chat";
import { getState } from "@/stores";

export async function fetchSessionTodo(sessionId: string): Promise<void> {
  try {
    const todo = await getSessionTodoApi(sessionId);
    getState().setSessionTodo(
      sessionId,
      todo
        ? {
            items: todo.items.map((item) => ({ content: item.content, status: item.status })),
            explanation: todo.explanation,
            edited: todo.edited
          }
        : null
    );
  } catch {}
}
