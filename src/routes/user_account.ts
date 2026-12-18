import { parentIframeCommunication } from "../lib/utils";

export function usernameSelectionFeedback(obj: any) {
  let str = "";
  if (obj.value != undefined && obj.value.length > 0) {
    if (obj.value.length > 0) {
      str += "@";
    }
    str += obj.value;
    if (obj.valid == true && obj.value.length > 0) {
      str += " is available";
    } else if (obj.valid == false) {
      str += " is not available";
    }
  }
  return str;
}

export async function loginToProfileCloud() {
  await parentIframeCommunication({
    windowPostMessageName: "loginToProfileCloud",
    dataForParent: {},
  });
}

export async function logoutFromProfileCloud() {
  await parentIframeCommunication({
    windowPostMessageName: "logoutFromProfileCloud",
    dataForParent: {},
  });
}

export interface UserNameInput {
  value: string | null;
  exists: boolean;
  valid: boolean;
  active: boolean;
}
