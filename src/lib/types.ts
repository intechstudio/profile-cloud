export type EditorReturnType = {
  ok: boolean;
  data: any;
  // In the answer to profileCloudMounted: whether the editor has a folder
  // of configs. Missing from an editor older than the move off Firebase.
  fileAccess?: boolean;
};
