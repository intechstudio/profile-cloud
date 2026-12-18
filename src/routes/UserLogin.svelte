<script lang="ts">
  import { onDestroy } from "svelte";
  import { userAccountService } from "../lib/stores";
  import { api } from "../lib/api";
  import { UsernameSchema } from "../lib/schemas";
  import { parentIframeCommunication } from "../lib/utils";
  import { submitAnalytics } from "./analytics";
  import {
    Block,
    BlockBody,
    BlockColumn,
    BlockRow,
    BlockTitle,
  } from "@intechstudio/grid-uikit";
  import {
    MoltenPushButton,
    MoltenInput,
    IconButton,
  } from "@intechstudio/grid-uikit";

  import {
    usernameSelectionFeedback,
    loginToProfileCloud,
    logoutFromProfileCloud,
    type UserNameInput,
  } from "./user_account";
  import VersionStamp from "./VersionStamp.svelte";

  export let usernameInput: UserNameInput;

  let nameFieldValue = "";

  $: {
    checkIfUsernameAvailable(nameFieldValue);
    usernameInput.value = nameFieldValue;
  }

  const userAccountSubscription = userAccountService.subscribe(
    async (userAccount) => {
      // Nothing of the previous user's name stays in the panel.
      usernameInput.value = null;
      nameFieldValue = "";
      if (userAccount.account?.uid) {
        const uid = userAccount.account.uid;
        const username = await api
          .me()
          .then((me) => me.username)
          .catch(() => undefined);
        // Another user signed in while this one was asked for.
        if (api.userId() !== uid) return;
        if (username) {
          usernameInput.exists = true;
          usernameInput.value = "@" + username;
        } else {
          usernameInput.exists = false;
        }

        submitAnalytics({
          eventName: "Cloud Action",
          payload: {
            click: "Login user",
          },
        });
      } else {
        usernameInput.exists = false;
        submitAnalytics({
          eventName: "Cloud Action",
          payload: {
            click: "Logout user",
          },
        });
      }
    },
  );

  onDestroy(() => {
    userAccountSubscription();
  });

  async function setUserName(username?: string) {
    if (!usernameInput.valid) {
      return;
    }

    try {
      const me = await api.chooseUsername(username ?? "");
      usernameInput.exists = true;
      usernameInput.value = "@" + me.username;
    } catch (e: any) {
      parentIframeCommunication({
        windowPostMessageName: "sendLogMessage",
        dataForParent: {
          type: "fail",
          message: `The username could not be saved. ${e?.message ?? e}`,
        },
      });
    }
  }

  let availabilityCheck = 0;
  async function checkIfUsernameAvailable(username: string) {
    const check = ++availabilityCheck;
    if (!UsernameSchema.safeParse(username).success) {
      usernameInput.valid = false;
      return;
    }
    const available = await api.usernameAvailable(username).catch(() => false);
    // Only the answer for what is typed now counts.
    if (check === availabilityCheck) usernameInput.valid = available;
  }
</script>

{#if !$userAccountService.account}
  <Block border="green">
    <BlockRow>
      <BlockBody>Login to save and browse your profiles</BlockBody>

      <MoltenPushButton
        text={"Login"}
        style={"accept"}
        click={() => {
          loginToProfileCloud();
          submitAnalytics({
            eventName: "Cloud Action",
            payload: {
              click: "Login attempt",
            },
          });
        }}
      />
    </BlockRow>
  </Block>
{:else if usernameInput.exists == false}
  <BlockColumn border="orange">
    <BlockBody>
      Before using the cloud, enter a username which will be displayed with your
      public profiles.
    </BlockBody>
    <BlockRow>
      <MoltenInput bind:target={nameFieldValue} />
      <span class="testid" data-testid="username-save">
        <IconButton
          iconPath="save_as_02"
          tooltipText="Save"
          tooltipDelay={0}
          onClick={() => {
            usernameInput.active = false;
            setUserName(usernameInput.value ?? "");
            submitAnalytics({
              eventName: "Cloud Action",
              payload: {
                click: "Change user name",
              },
            });
          }}
        />
      </span>
    </BlockRow>
    <div style="color: {usernameInput.valid ? '#10b981' : '#f59e0b'}">
      {usernameSelectionFeedback(usernameInput)}
    </div>
  </BlockColumn>
{:else}<Block>
    <BlockRow
      ><BlockBody>
        Logged in as {usernameInput.value ?? ""}
      </BlockBody>
      <IconButton
        iconPath="log_out"
        tooltipText="Logout"
        tooltipDelay={0}
        onClick={() => {
          logoutFromProfileCloud();
          submitAnalytics({
            eventName: "Cloud Action",
            payload: {
              click: "Logout attempt",
            },
          });
        }}
      />
    </BlockRow></Block
  >
{/if}
<VersionStamp />

<style>
  /* Wraps a uikit button that cannot carry a data-testid itself. */
  .testid {
    display: contents;
  }
</style>
