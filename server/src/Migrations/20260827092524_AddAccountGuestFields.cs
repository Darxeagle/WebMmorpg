using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace WebMmorpg.Server.Migrations
{
    /// <inheritdoc />
    public partial class AddAccountGuestFields : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "IsGuest",
                table: "Accounts",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<int>(
                name: "MergedIntoAccountId",
                table: "Accounts",
                type: "integer",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "IsGuest",
                table: "Accounts");

            migrationBuilder.DropColumn(
                name: "MergedIntoAccountId",
                table: "Accounts");
        }
    }
}
