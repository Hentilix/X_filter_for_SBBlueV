import { describe, expect, test } from "bun:test";
import { extractGraphqlMetadata } from "../src/graphqlParser";

describe("extractGraphqlMetadata", () => {
  test("extracts users and tweetAuthors from HomeTimeline + TweetWithVisibilityResults payload", () => {
    const samplePayload = {
      data: {
        home: {
          home_timeline_urt: {
            instructions: [
              {
                type: "TimelineAddEntries",
                entries: [
                  {
                    entryId: "tweet-190000000001",
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: "Tweet",
                            rest_id: "190000000001",
                            core: {
                              user_results: {
                                result: {
                                  __typename: "User",
                                  rest_id: "888001",
                                  is_blue_verified: true,
                                  legacy: {
                                    screen_name: "ai_slop_king",
                                    following: false,
                                    description: "每日分享AI暴富秘籍",
                                  },
                                },
                              },
                            },
                            legacy: {
                              full_text: "震惊！这5个AI工具让你月入10万...",
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    entryId: "tweet-190000000002",
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: "TweetWithVisibilityResults",
                            tweet: {
                              __typename: "Tweet",
                              rest_id: "190000000002",
                              core: {
                                user_results: {
                                  result: {
                                    __typename: "User",
                                    rest_id: "888002",
                                    is_blue_verified: true,
                                    relationship_perspectives: {
                                      following: true,
                                    },
                                    core: {
                                      screen_name: "real_dev_friend",
                                    },
                                    legacy: {
                                      description: "Systems engineer",
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const result = extractGraphqlMetadata(samplePayload);
    expect(result.users).toHaveLength(2);

    const slopUser = result.users.find((u) => u.restId === "888001");
    expect(slopUser).toEqual({
      restId: "888001",
      screenName: "ai_slop_king",
      isBlueVerified: true,
      following: false,
      bio: "每日分享AI暴富秘籍",
    });

    const friend = result.users.find((u) => u.restId === "888002");
    expect(friend).toEqual({
      restId: "888002",
      screenName: "real_dev_friend",
      isBlueVerified: true,
      following: true,
      bio: "Systems engineer",
    });

    expect(result.tweetAuthors).toEqual({
      "190000000001": "888001",
      "190000000002": "888002",
    });
  });

  test("handles empty or non-object payloads safely", () => {
    expect(extractGraphqlMetadata(null)).toEqual({ users: [], tweetAuthors: {} });
    expect(extractGraphqlMetadata({})).toEqual({ users: [], tweetAuthors: {} });
  });
});
