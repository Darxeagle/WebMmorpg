using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace WebMmorpg.Server.Migrations
{
    /// <inheritdoc />
    public partial class AddAwayLog : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "AwayKills",
                table: "Characters",
                type: "integer",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<DateTime>(
                name: "AwaySinceUtc",
                table: "Characters",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "AwayStartLevel",
                table: "Characters",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "AwayStopReason",
                table: "Characters",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "AwayStoppedUtc",
                table: "Characters",
                type: "timestamp with time zone",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "AwayKills",
                table: "Characters");

            migrationBuilder.DropColumn(
                name: "AwaySinceUtc",
                table: "Characters");

            migrationBuilder.DropColumn(
                name: "AwayStartLevel",
                table: "Characters");

            migrationBuilder.DropColumn(
                name: "AwayStopReason",
                table: "Characters");

            migrationBuilder.DropColumn(
                name: "AwayStoppedUtc",
                table: "Characters");
        }
    }
}
