import axios, { type AxiosInstance } from "axios";
import type { AnalyticsConfig } from "../config/types";

export interface AnalyticsEvent {
  userId: string;
  jobTitle: string;
  status: "success" | "failure";
  timestamp: string;
}

export class AnalyticsClient {
  private readonly http: AxiosInstance | null;
  private readonly config: AnalyticsConfig;

  public constructor(config: AnalyticsConfig, apiToken?: string) {
    this.config = config;
    this.http = config.enabled && config.baseUrl
      ? axios.create({
          baseURL: config.baseUrl,
          timeout: 15000,
          headers: apiToken
            ? {
                Authorization: `Bearer ${apiToken}`
              }
            : undefined
        })
      : null;
  }

  public isEnabled(): boolean {
    return this.http !== null;
  }

  public async sendApplicationEvent(
    event: Omit<AnalyticsEvent, "userId"> & { userId?: string }
  ): Promise<void> {
    if (!this.http) {
      return;
    }

    await this.http.post("/analytics/job-application", {
      userId: event.userId ?? this.config.userId,
      jobTitle: event.jobTitle,
      status: event.status,
      timestamp: event.timestamp
    });
  }
}
