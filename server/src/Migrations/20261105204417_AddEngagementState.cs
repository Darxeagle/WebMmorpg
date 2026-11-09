using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace WebMmorpg.Server.Migrations
{
    /// <inheritdoc />
    public partial class AddEngagementState : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "IgnoredStreak",
                table: "TelegramContacts",
                type: "integer",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<DateTime>(
                name: "LastBotMessageReactedUtc",
                table: "TelegramContacts",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "LastBotMessageResolved",
                table: "TelegramContacts",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<DateTime>(
                name: "LastBotMessageUtc",
                table: "TelegramContacts",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "LastSeenUtc",
                table: "TelegramContacts",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "NudgeSentUtc",
                table: "TelegramContacts",
                type: "timestamp with time zone",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "IgnoredStreak",
                table: "TelegramContacts");

            migrationBuilder.DropColumn(
                name: "LastBotMessageReactedUtc",
                table: "TelegramContacts");

            migrationBuilder.DropColumn(
                name: "LastBotMessageResolved",
                table: "TelegramContacts");

            migrationBuilder.DropColumn(
                name: "LastBotMessageUtc",
                table: "TelegramContacts");

            migrationBuilder.DropColumn(
                name: "LastSeenUtc",
                table: "TelegramContacts");

            migrationBuilder.DropColumn(
                name: "NudgeSentUtc",
                table: "TelegramContacts");
        }
    }
}
