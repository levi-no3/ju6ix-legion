export type AskUserHandler = (question: string, options?: string[]) => Promise<string>;

export interface DeliverableRecord {
  id: string;
  title: string;
  path?: string;
  content?: string;
  kind: string;
  createdAt: number;
}

export interface QuestionInput {
  question: string;
  options?: string[];
  multiple?: boolean;
}
